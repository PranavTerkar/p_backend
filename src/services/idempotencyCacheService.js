const { redis } = require("../configs/redis");

const TTL_SECONDS = Number(process.env.IDEMPOTENCY_TTL_SECONDS || 86400);

const cacheKey = (organizationId, idempotencyKey) =>
  `idempotency:${organizationId}:${idempotencyKey}`;

// Unlike rate limiting, idempotency has a real correctness backstop: the
// unique index on events(organization_id, idempotency_key) (see
// docs/database.md). Redis here is purely a fast-path lookup to avoid an
// unnecessary insert-then-catch-conflict round trip — so if Redis is
// unavailable, we fail OPEN (treat as a cache miss) rather than closed.
// Correctness does not depend on Redis being up.
const lookupEventId = async (organizationId, idempotencyKey) => {
  try {
    return await redis.get(cacheKey(organizationId, idempotencyKey));
  } catch (err) {
    console.error("Idempotency cache lookup failed, falling through to DB:", err.message);
    return null;
  }
};

const storeEventId = async (organizationId, idempotencyKey, eventId) => {
  try {
    await redis.set(cacheKey(organizationId, idempotencyKey), eventId, "EX", TTL_SECONDS);
  } catch (err) {
    console.error("Idempotency cache write failed (non-fatal):", err.message);
  }
};

module.exports = { lookupEventId, storeEventId };
