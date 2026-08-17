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

module.exports = { create, findActiveByHash, touchLastUsed };
