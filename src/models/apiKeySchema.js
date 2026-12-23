const { pool } = require("../configs/db");

const create = async ({ organizationId, name, keyHash }) => {
  const { rows } = await pool.query(
    `INSERT INTO api_keys (organization_id, name, key_hash)
     VALUES ($1, $2, $3)
     RETURNING id, organization_id, name, created_at`,
    [organizationId, name, keyHash]
  );
  return rows[0];
};

const findActiveByHash = async (keyHash) => {
  const { rows } = await pool.query(
    `SELECT id, organization_id, name, revoked_at
     FROM api_keys
     WHERE key_hash = $1 AND revoked_at IS NULL`,
    [keyHash]
  );
  return rows[0];
};

const touchLastUsed = async (id) => {
  await pool.query("UPDATE api_keys SET last_used_at = now() WHERE id = $1", [id]);
};

const listByOrganization = async (organizationId) => {
  const { rows } = await pool.query(
    `SELECT id, organization_id, name, created_at, last_used_at, revoked_at
     FROM api_keys
     WHERE organization_id = $1
     ORDER BY created_at DESC, id`,
    [organizationId]
  );
  return rows;
};

// Membership is checked in the same statement, so a key in another tenant
// looks exactly like one that doesn't exist. Revoking twice keeps the
// original revoked_at.
const revokeForMember = async ({ id, userId }) => {
  const { rowCount } = await pool.query(
    `UPDATE api_keys k
     SET revoked_at = COALESCE(k.revoked_at, now())
     FROM organization_members m
     WHERE k.id = $1 AND m.organization_id = k.organization_id AND m.user_id = $2`,
    [id, userId]
  );
  return rowCount > 0;
};

module.exports = { create, findActiveByHash, touchLastUsed, listByOrganization, revokeForMember };
