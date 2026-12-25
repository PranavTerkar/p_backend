const auditLogSchema = require("../models/auditLogSchema");
const deliverySchema = require("../models/deliverySchema");
const endpointSchema = require("../models/endpointSchema");
const eventSchema = require("../models/eventSchema");
const organizationSchema = require("../models/organizationSchema");
const withTransaction = require("../utils/withTransaction");

const httpError = (status, message) => Object.assign(new Error(message), { status });

const withAttempts = async (deliveries) => {
  const attempts = await deliverySchema.listAttempts(deliveries.map((d) => d.id));
  return deliveries.map((d) => ({ ...d, attempts: attempts.filter((a) => a.delivery_id === d.id) }));
};

const listDeliveries = async ({ organizationId, userId, eventId, endpointId }) => {
  if (!(await organizationSchema.isMember({ organizationId, userId }))) {
    throw httpError(403, "You do not have access to this organization");
  }
  return withAttempts(await deliverySchema.list({ organizationId, eventId, endpointId }));
};

const getDelivery = async ({ id, userId }) => {
  const delivery = await deliverySchema.findForMember({ id, userId });
  if (!delivery) throw httpError(404, "Delivery not found");
  return (await withAttempts([delivery]))[0];
};

// Creates new deliveries and leaves the old ones, with their attempts, as they were.
const replayEvent = ({ eventId, endpointId, userId }) =>
  withTransaction(async (client) => {
    const event = await eventSchema.findForMember({ id: eventId, userId }, client);
    if (!event) throw httpError(404, "Event not found");
    const deliveryIds = await deliverySchema.createReplays({ eventId, endpointId }, client);
    if (deliveryIds.length === 0) {
      throw httpError(409, endpointId ? "This endpoint is disabled or deleted" : "No active endpoint receives this event type");
    }
    await auditLogSchema.record(client, {
      organizationId: event.organization_id,
      userId,
      action: "event.replayed",
      resourceType: "event",
      resourceId: eventId,
      metadata: { deliveryIds },
    });
    return deliveryIds;
  });

const sendTest = ({ endpointId, userId }) =>
  withTransaction(async (client) => {
    const endpoint = await endpointSchema.findForMember({ id: endpointId, userId }, client);
    if (!endpoint) throw httpError(404, "Endpoint not found");
    const eventId = await eventSchema.insertTest(endpoint.organization_id, client);
    const [deliveryId] = await deliverySchema.createReplays({ eventId, endpointId }, client);
    if (!deliveryId) throw httpError(409, "Enable this endpoint before testing it");
    return deliveryId;
  });

module.exports = { listDeliveries, getDelivery, replayEvent, sendTest };
