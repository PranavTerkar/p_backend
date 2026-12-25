const { pool } = require("../configs/db");

const SELECT = `
  SELECT e.id, e.organization_id, e.name, e.url, e.status, e.created_at, e.updated_at,
         ARRAY(SELECT t.event_type FROM endpoint_event_types t
               WHERE t.endpoint_id = e.id ORDER BY t.event_type) AS event_types
  FROM endpoints e
`;

const listByOrganization = async (organizationId) => {
  const { rows } = await pool.query(
    `${SELECT} WHERE e.organization_id = $1 AND e.deleted_at IS NULL ORDER BY e.created_at DESC, e.id`,
    [organizationId]
  );
  return rows;
};

// Membership is part of the lookup, so another tenant's endpoint looks exactly
// like one that doesn't exist.
const findForMember = async ({ id, userId }, client = pool) => {
  const { rows } = await client.query(
    `${SELECT}
     JOIN organization_members m ON m.organization_id = e.organization_id AND m.user_id = $2
     WHERE e.id = $1 AND e.deleted_at IS NULL`,
    [id, userId]
  );
  return rows[0];
};

// Changes to one endpoint run one at a time.
const lockForMember = async ({ id, userId }, client) => {
  const { rowCount } = await client.query(
    `SELECT 1 FROM endpoints e
     JOIN organization_members m ON m.organization_id = e.organization_id AND m.user_id = $2
     WHERE e.id = $1 AND e.deleted_at IS NULL
     FOR UPDATE OF e`,
    [id, userId]
  );
  return rowCount > 0;
};

const insert = async ({ id, organizationId, name, url }, client) => {
  await client.query("INSERT INTO endpoints (id, organization_id, name, url) VALUES ($1, $2, $3, $4)", [
    id,
    organizationId,
    name,
    url,
  ]);
};

const update = async (id, { name, url, status }, client) => {
  await client.query(
    `UPDATE endpoints
     SET name = COALESCE($2, name), url = COALESCE($3, url), status = COALESCE($4, status), updated_at = now()
     WHERE id = $1`,
    [id, name ?? null, url ?? null, status ?? null]
  );
};

const replaceEventTypes = async (id, eventTypes, client) => {
  await client.query("DELETE FROM endpoint_event_types WHERE endpoint_id = $1", [id]);
  await client.query(
    "INSERT INTO endpoint_event_types (endpoint_id, event_type) SELECT $1, unnest($2::text[])",
    [id, eventTypes]
  );
};

const softDelete = async (id, client) => {
  await client.query("UPDATE endpoints SET deleted_at = now(), updated_at = now() WHERE id = $1", [id]);
};

const insertSecret = async (id, encryptedSecret, client) => {
  await client.query(
    `INSERT INTO endpoint_secrets (endpoint_id, encrypted_secret, version)
     SELECT $1, $2, COALESCE(MAX(version), 0) + 1 FROM endpoint_secrets WHERE endpoint_id = $1`,
    [id, encryptedSecret]
  );
};

// revoked_at may be in the future: until then the secret is still valid.
const expireCurrentSecrets = async (id, overlapHours, client) => {
  const { rows } = await client.query(
    `UPDATE endpoint_secrets SET revoked_at = now() + make_interval(hours => $2)
     WHERE endpoint_id = $1 AND revoked_at IS NULL
     RETURNING revoked_at`,
    [id, overlapHours]
  );
  return rows[0]?.revoked_at ?? null;
};

// Newest first. A secret being rotated out is valid until its revoked_at.
const listValidSecrets = async (id) => {
  const { rows } = await pool.query(
    `SELECT encrypted_secret FROM endpoint_secrets
     WHERE endpoint_id = $1 AND (revoked_at IS NULL OR revoked_at > now())
     ORDER BY version DESC`,
    [id]
  );
  return rows.map((row) => row.encrypted_secret);
};

// Disables an endpoint whose last `threshold` finished deliveries all ran out of
// retries. Only counts deliveries since the endpoint was last changed, so one
// that was fixed and enabled again gets a fresh start.
const disableIfFailing = async (id, threshold, client) => {
  // Waits for other deliveries to this endpoint that are finishing right now.
  await client.query("SELECT 1 FROM endpoints WHERE id = $1 FOR NO KEY UPDATE", [id]);
  const { rowCount } = await client.query(
    `UPDATE endpoints e SET status = 'DISABLED', updated_at = now()
     WHERE e.id = $1 AND e.status = 'ACTIVE' AND $2 = (
       SELECT count(*) FILTER (WHERE recent.status = 'DLQ') FROM (
         SELECT d.status FROM deliveries d
         WHERE d.endpoint_id = $1 AND d.status IN ('SUCCESS', 'FAILED', 'DLQ') AND d.completed_at > e.updated_at
         ORDER BY d.completed_at DESC LIMIT $2
       ) recent
     )`,
    [id, threshold]
  );
  return rowCount > 0;
};

module.exports = {
  listByOrganization,
  findForMember,
  lockForMember,
  insert,
  update,
  replaceEventTypes,
  softDelete,
  insertSecret,
  expireCurrentSecrets,
  listValidSecrets,
  disableIfFailing,
};
