const { redis } = require("../configs/redis");

const MAX_REQUESTS = Number(process.env.RATE_LIMIT_MAX || 100);
const WINDOW_SECONDS = Number(process.env.RATE_LIMIT_WINDOW_SECONDS || 60);

// Fixed-window counter, scoped by API key (docs/architecture.md: API-level
// limits apply per API key/tenant/IP). Rate limiting has no correctness
// backstop anywhere else in the system, so — unlike idempotency below — a
// Redis outage here MUST fail closed: silently failing open would remove
// the exact protection this exists for (one broken tenant exhausting
// shared capacity).
const checkRateLimit = async (apiKeyId) => {
  const window = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
  const key = `ratelimit:apikey:${apiKeyId}:${window}`;

  let count;
  try {
    count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, WINDOW_SECONDS);
    }
  } catch (err) {
    const wrapped = new Error("Rate limiting temporarily unavailable");
    wrapped.status = 503;
    throw wrapped;
  }

  if (count > MAX_REQUESTS) {
    const retryAfter = WINDOW_SECONDS - (Math.floor(Date.now() / 1000) % WINDOW_SECONDS);
    const err = new Error("Rate limit exceeded");
    err.status = 429;
    err.retryAfter = retryAfter;
    throw err;
  }
};

module.exports = { checkRateLimit };
