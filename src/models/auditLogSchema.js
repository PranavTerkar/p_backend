// Always takes the caller's client, so the entry commits or rolls back
// together with the change it describes.
const record = async (client, { organizationId, userId, actorType = "user", action, resourceType, resourceId, metadata }) => {
  await client.query(
    `INSERT INTO audit_logs (organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [organizationId, actorType, String(userId), action, resourceType, resourceId, metadata || null]
  );
};

module.exports = { record };
