const crypto = require("crypto");
const { pool } = require("../configs/db");
const auditLogSchema = require("../models/auditLogSchema");
const endpointSchema = require("../models/endpointSchema");
const organizationSchema = require("../models/organizationSchema");
const secretBox = require("../utils/secretBox");
const { assertSafeEndpointUrl } = require("../utils/endpointUrl");

// After a rotation both secrets stay valid for this long, so customers can
// switch over without rejecting deliveries.
const ROTATION_OVERLAP_HOURS = 24;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const notFound = () => httpError(404, "Endpoint not found");

const generateSecret = () => `whsec_${crypto.randomBytes(32).toString("base64url")}`;

const requireMembership = async ({ organizationId, userId }) => {
  if (!(await organizationSchema.isMember({ organizationId, userId }))) {
    throw httpError(403, "You do not have access to this organization");
  }
};

const withTransaction = async (work) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

const listEndpoints = async ({ organizationId, userId }) => {
  await requireMembership({ organizationId, userId });
  return endpointSchema.listByOrganization(organizationId);
};

const getEndpoint = async ({ id, userId }) => {
  const endpoint = await endpointSchema.findForMember({ id, userId });
  if (!endpoint) throw notFound();
  return endpoint;
};

const createEndpoint = async ({ organizationId, userId, name, url, eventTypes }) => {
  await requireMembership({ organizationId, userId });
  const safeUrl = await assertSafeEndpointUrl(url);

  const id = crypto.randomUUID();
  const secret = generateSecret();
  const encryptedSecret = secretBox.encrypt(secret, id);

  const endpoint = await withTransaction(async (client) => {
    await endpointSchema.insert({ id, organizationId, name, url: safeUrl }, client);
    await endpointSchema.replaceEventTypes(id, eventTypes, client);
    await endpointSchema.insertSecret(id, encryptedSecret, client);
    await auditLogSchema.record(client, {
      organizationId,
      userId,
      action: "endpoint.created",
      resourceType: "endpoint",
      resourceId: id,
    });
    return endpointSchema.findForMember({ id, userId }, client);
  });

  return { endpoint, secret };
};

// Loads and locks the endpoint, applies the change and records it, all in one
// transaction.
const changeEndpoint = ({ id, userId, action, metadata }, change) =>
  withTransaction(async (client) => {
    if (!(await endpointSchema.lockForMember({ id, userId }, client))) throw notFound();
    const { organization_id: organizationId } = await endpointSchema.findForMember({ id, userId }, client);
    const result = await change(client);
    await auditLogSchema.record(client, {
      organizationId,
      userId,
      action,
      resourceType: "endpoint",
      resourceId: id,
      metadata,
    });
    return result;
  });

const updateEndpoint = async ({ id, userId, changes }) => {
  // Checked first, so outsiders can't use this route to make us look up hosts.
  await getEndpoint({ id, userId });
  const { eventTypes, ...columns } = changes;
  if (columns.url !== undefined) columns.url = await assertSafeEndpointUrl(columns.url);

  const metadata = { changed: Object.keys(changes) };
  return changeEndpoint({ id, userId, action: "endpoint.updated", metadata }, async (client) => {
    await endpointSchema.update(id, columns, client);
    if (eventTypes) await endpointSchema.replaceEventTypes(id, eventTypes, client);
    return endpointSchema.findForMember({ id, userId }, client);
  });
};

const deleteEndpoint = ({ id, userId }) =>
  changeEndpoint({ id, userId, action: "endpoint.deleted" }, (client) => endpointSchema.softDelete(id, client));

const rotateSecret = async ({ id, userId }) => {
  const secret = generateSecret();
  const previousSecretExpiresAt = await changeEndpoint(
    { id, userId, action: "endpoint.secret_rotated" },
    async (client) => {
      const encryptedSecret = secretBox.encrypt(secret, id);
      const expiresAt = await endpointSchema.expireCurrentSecrets(id, ROTATION_OVERLAP_HOURS, client);
      await endpointSchema.insertSecret(id, encryptedSecret, client);
      return expiresAt;
    }
  );
  return { secret, previousSecretExpiresAt };
};

module.exports = { listEndpoints, getEndpoint, createEndpoint, updateEndpoint, deleteEndpoint, rotateSecret };
