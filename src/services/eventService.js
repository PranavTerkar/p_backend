const eventSchema = require("../models/eventSchema");
const organizationSchema = require("../models/organizationSchema");
const idempotencyCache = require("./idempotencyCacheService");
const kafkaProducer = require("./kafkaProducerService");
const deepEqual = require("../utils/deepEqual");

const UNIQUE_VIOLATION = "23505";

const conflictError = () => {
  const err = new Error("Idempotency-Key already used with a different payload");
  err.status = 409;
  return err;
};

const persistenceError = () => {
  const err = new Error("Failed to persist event — the request was not accepted");
  err.status = 503;
  return err;
};

const deliveryPendingError = () => {
  const err = new Error(
    "Event was durably recorded but could not yet be queued for delivery. Retry the exact same " +
      "request (with the same Idempotency-Key, if any) — it will not create a duplicate event."
  );
  err.status = 503;
  return err;
};

// Finds (or creates) the durable event row for this request. Returns an
// existing row untouched if this is a genuine retry; throws 409 if the same
// Idempotency-Key is reused with a different payload (docs/database.md).
const resolveEvent = async ({ organizationId, type, payload, source, metadata, idempotencyKey }) => {
  if (idempotencyKey) {
    const cachedId = await idempotencyCache.lookupEventId(organizationId, idempotencyKey);
    if (cachedId) {
      const existing = await eventSchema.findById(cachedId);
      if (existing) {
        if (!deepEqual(existing.payload, payload)) throw conflictError();
        return existing;
      }
      // Cache pointed at a row that's gone — fall through and re-resolve via Postgres.
    }
  }

  try {
    return await eventSchema.insert({ organizationId, type, payload, source, metadata, idempotencyKey });
  } catch (err) {
    if (idempotencyKey && err.code === UNIQUE_VIOLATION) {
      // Lost a race against a concurrent request with the same key — the
      // Postgres unique constraint is the real correctness guarantee here,
      // Redis is only ever a fast-path shortcut (docs/architecture.md).
      const existing = await eventSchema.findByIdempotencyKey({ organizationId, idempotencyKey });
      if (!existing) throw persistenceError();
      if (!deepEqual(existing.payload, payload)) throw conflictError();
      return existing;
    }
    throw persistenceError();
  }
};

// The gap between "accepted" and "durable and in the pipeline" lives here:
// we only return success once the event is BOTH committed to Postgres AND
// published to Kafka. A crash or outage between those two steps leaves a
// published_at IS NULL row — safe (no data loss, no duplicate on retry),
// but not yet actually flowing downstream. See docs/decisions.md ADR-001/003.
const ingestEvent = async ({ organizationId, type, payload, source, metadata, idempotencyKey }) => {
  const event = await resolveEvent({ organizationId, type, payload, source, metadata, idempotencyKey });

  if (idempotencyKey) {
    await idempotencyCache.storeEventId(organizationId, idempotencyKey, event.id);
  }

  if (event.published_at) {
    return event;
  }

  try {
    await kafkaProducer.publishEvent(event);
  } catch (err) {
    console.error("Kafka publish failed:", err.message);
    throw deliveryPendingError();
  }

  try {
    return await eventSchema.markPublished(event.id);
  } catch (err) {
    // Kafka already has the message at this point — a retry here re-publishes
    // rather than losing the event, which is a duplicate-delivery risk we
    // already accept under at-least-once semantics (docs/decisions.md ADR-005),
    // not a new failure mode.
    console.error("Failed to record published_at after a successful publish:", err.message);
    throw deliveryPendingError();
  }
};

// Dashboard-side read (JWT + membership), distinct from the API-key-authenticated
// ingestion path above — see docs/api.md on the two auth mechanisms.
const listEvents = async ({ organizationId, requestingUserId }) => {
  const isMember = await organizationSchema.isMember({ organizationId, userId: requestingUserId });
  if (!isMember) {
    const err = new Error("You do not have access to this organization");
    err.status = 403;
    throw err;
  }

  return eventSchema.listByOrganization(organizationId);
};

module.exports = { ingestEvent, listEvents };
