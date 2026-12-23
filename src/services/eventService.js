const eventSchema = require("../models/eventSchema");
const organizationSchema = require("../models/organizationSchema");
const idempotencyCache = require("./idempotencyCacheService");
const kafkaProducer = require("./kafkaProducerService");
const deepEqual = require("../utils/deepEqual");

const UNIQUE_VIOLATION = "23505";

const conflictError = () => {
  const err = new Error("Idempotency-Key already used with a different event type or payload");
  err.status = 409;
  return err;
};

const persistenceError = () => {
  const err = new Error("Failed to persist event — the request was not accepted");
  err.status = 503;
  return err;
};

// A retry must repeat the whole event: the same payload under a different type
// is a different event, not a retry.
const isSameRequest = (existing, { type, payload }) =>
  existing.type === type && deepEqual(existing.payload, payload);

// Finds (or creates) the durable event row for this request. Returns an
// existing row untouched if this is a genuine retry; throws 409 if the same
// Idempotency-Key is reused with a different type or payload (docs/database.md).
const resolveEvent = async ({ organizationId, type, payload, source, metadata, idempotencyKey }) => {
  if (idempotencyKey) {
    const cachedId = await idempotencyCache.lookupEventId(organizationId, idempotencyKey);
    if (cachedId) {
      const existing = await eventSchema.findById(cachedId);
      if (existing) {
        if (!isSameRequest(existing, { type, payload })) throw conflictError();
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
      if (!isSameRequest(existing, { type, payload })) throw conflictError();
      return existing;
    }
    throw persistenceError();
  }
};

const PUBLISH_WAIT_MS = Number(process.env.EVENT_PUBLISH_WAIT_MS || 2000);

const publishAndMark = async (event) => {
  await kafkaProducer.publishEvent(event);
  await eventSchema.markPublished(event.id);
};

// Tries to publish right away, but never fails the request and never holds it
// longer than PUBLISH_WAIT_MS. Anything left unpublished is picked up by
// eventSweeperService.
const tryPublish = async (event) => {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, PUBLISH_WAIT_MS);
  });
  const publish = publishAndMark(event).catch((err) => {
    console.error(`Event ${event.id} saved but not published yet:`, err.message);
  });

  await Promise.race([publish, timeout]);
  clearTimeout(timer);
};

// An event is accepted once it is committed to Postgres. If Kafka is down the
// row stays published_at IS NULL and the sweeper publishes it after Kafka
// recovers, so the customer never has to retry an event we already hold. See
// docs/decisions.md ADR-001.
const ingestEvent = async ({ organizationId, type, payload, source, metadata, idempotencyKey }) => {
  const event = await resolveEvent({ organizationId, type, payload, source, metadata, idempotencyKey });

  if (idempotencyKey) {
    await idempotencyCache.storeEventId(organizationId, idempotencyKey, event.id);
  }

  if (!event.published_at) {
    await tryPublish(event);
  }

  return event;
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
