const connectProducer = require("../configs/kafka");

const { producer, EVENTS_TOPIC } = connectProducer;

// Partition key is organization_id (see docs/architecture.md ADR-001): all
// events for a tenant land on the same partition, giving per-tenant
// ordering without a global bottleneck.
const publishEvent = async (event) => {
  await connectProducer();
  await producer.send({
    topic: EVENTS_TOPIC,
    messages: [
      {
        key: event.organization_id,
        value: JSON.stringify({
          id: event.id,
          organizationId: event.organization_id,
          type: event.type,
          payload: event.payload,
          source: event.source,
          metadata: event.metadata,
          createdAt: event.created_at,
        }),
      },
    ],
  });
};

module.exports = { publishEvent };
