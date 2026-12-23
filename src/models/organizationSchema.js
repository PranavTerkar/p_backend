const { pool } = require("../configs/db");

const createWithOwner = async ({ name, ownerUserId }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: orgRows } = await client.query(
      "INSERT INTO organizations (name) VALUES ($1) RETURNING id, name, created_at, updated_at",
      [name]
    );
    const organization = orgRows[0];

    await client.query(
      "INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')",
      [organization.id, ownerUserId]
    );

    await client.query("COMMIT");
    return organization;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

const listForUser = async (userId) => {
  const { rows } = await pool.query(
    `SELECT o.id, o.name, o.created_at, o.updated_at
     FROM organizations o
     JOIN organization_members m ON m.organization_id = o.id
     WHERE m.user_id = $1
     ORDER BY o.created_at, o.id`,
    [userId]
  );
  return rows;
};

const isMember = async ({ organizationId, userId }) => {
  const { rows } = await pool.query(
    "SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2",
    [organizationId, userId]
  );
  return rows.length > 0;
};

module.exports = { createWithOwner, listForUser, isMember };
