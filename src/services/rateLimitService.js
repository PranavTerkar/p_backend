const crypto = require("node:crypto");
const { redis } = require("../configs/redis");

const MAX_REQUESTS = Number(process.env.RATE_LIMIT_MAX || 100);
const WINDOW_SECONDS = Number(process.env.RATE_LIMIT_WINDOW_SECONDS || 60);

const LOGIN_WINDOW_SECONDS = 15 * 60;
const LOGIN_MAX_PER_EMAIL = Number(process.env.LOGIN_MAX_PER_EMAIL || 10);
// Higher, because an office or a mobile network can share one address.
const LOGIN_MAX_PER_IP = Number(process.env.LOGIN_MAX_PER_IP || 100);
const REGISTER_WINDOW_SECONDS = 60 * 60;
const REGISTER_MAX_PER_IP = Number(process.env.REGISTER_MAX_PER_IP || 20);

const windowKey = (name, windowSeconds) => `ratelimit:${name}:${Math.floor(Date.now() / 1000 / windowSeconds)}`;

// Fixed-window counter. Rate limiting has no correctness
// backstop anywhere else in the system, so — unlike idempotency — a
// Redis outage here MUST fail closed: silently failing open would remove
// the exact protection this exists for (one broken tenant exhausting
// shared capacity, or unlimited password guesses).
const hit = async ({ name, max, windowSeconds, message }) => {
  const key = windowKey(name, windowSeconds);

  let count;
  try {
    count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
  } catch (err) {
    const wrapped = new Error("Rate limiting temporarily unavailable");
    wrapped.status = 503;
    throw wrapped;
  }

  if (count > max) {
    const err = new Error(message);
    err.status = 429;
    err.retryAfter = windowSeconds - (Math.floor(Date.now() / 1000) % windowSeconds);
    throw err;
  }
};

// Scoped by API key (docs/architecture.md).
const checkRateLimit = (apiKeyId) =>
  hit({ name: `apikey:${apiKeyId}`, max: MAX_REQUESTS, windowSeconds: WINDOW_SECONDS, message: "Rate limit exceeded" });

// Hashed so that Redis holds no email addresses, and keys stay short.
const loginName = (email) =>
  `login:email:${crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex")}`;

// Counted before the password is checked, so that guesses sent all at once can't
// slip through. Unknown emails count too, or the limit would reveal which exist.
const checkLogin = async ({ email, ip }) => {
  const message = "Too many login attempts. Try again in a few minutes.";
  const windowSeconds = LOGIN_WINDOW_SECONDS;
  await hit({ name: `login:ip:${ip}`, max: LOGIN_MAX_PER_IP, windowSeconds, message });
  await hit({ name: loginName(email), max: LOGIN_MAX_PER_EMAIL, windowSeconds, message });
};

const clearLogin = async (email) => {
  try {
    await redis.del(windowKey(loginName(email), LOGIN_WINDOW_SECONDS));
  } catch {
    // The count runs out by itself. Not worth failing a correct login for.
  }
};

const checkRegister = (ip) =>
  hit({
    name: `register:ip:${ip}`,
    max: REGISTER_MAX_PER_IP,
    windowSeconds: REGISTER_WINDOW_SECONDS,
    message: "Too many sign-ups from this network. Try again later.",
  });

module.exports = { checkRateLimit, checkLogin, clearLogin, checkRegister, LOGIN_MAX_PER_EMAIL, REGISTER_MAX_PER_IP };
