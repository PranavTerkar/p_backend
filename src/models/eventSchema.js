const { pool } = require("../configs/db");

const COLUMNS = `
  id, organization_id, type, payload, source, metadata,
  idempotency_key, created_at, published_at
`;

const insert = async ({ organizationId, type, payload, source, metadata, idempotencyKey }) => {
  const { rows } = await pool.query(
    `INSERT INTO events (organization_id, type, payload, source, metadata, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${COLUMNS}`,
    [organizationId, type, payload, source || null, metadata || null, idempotencyKey || null]
  );
  return rows[0];
};

const findById = async (id) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM events WHERE id = $1`, [id]);
  return rows[0];
};

const findByIdempotencyKey = async ({ organizationId, idempotencyKey }) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM events WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0];
};

const markPublished = async (id) => {
  const { rows } = await pool.query(
    `UPDATE events SET published_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
    [id]
  );
  return rows[0];
};

// Used by the sweeper inside its own transaction, hence the explicit client.
const lockUnpublished = async (client, { graceSeconds, limit }) => {
  const { rows } = await client.query(
    `SELECT ${COLUMNS} FROM events
     WHERE published_at IS NULL AND created_at <= now() - make_interval(secs => $1)
     ORDER BY created_at
     LIMIT $2
     FOR UPDATE SKIP LOCKED`,
    [graceSeconds, limit]
  );
  return rows;
};

const markManyPublished = async (client, ids) => {
  await client.query("UPDATE events SET published_at = now() WHERE id = ANY($1::uuid[])", [ids]);
};

const LIST_LIMIT = 50;

const listByOrganization = async (organizationId) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM events WHERE organization_id = $1 ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
    [organizationId]
  );
  return rows;
};

module.exports = {
  insert,
  findById,
  findByIdempotencyKey,
  markPublished,
  lockUnpublished,
  markManyPublished,
  listByOrganization,
};
