// The retry rules, kept free of I/O (docs/failure-modes.md, ADR-007).

// Wait after attempt 1, 2, 3 and 4. When the fifth attempt fails, we give up.
const DELAYS_SECONDS = [5, 30, 300, 1800];
const MAX_ATTEMPTS = DELAYS_SECONDS.length + 1;
const MAX_DELAY_SECONDS = 1800;

// Retry-After is either a number of seconds or an HTTP date.
const parseRetryAfter = (value, now = Date.now()) => {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
};

// 4xx means the endpoint understood and refused, so repeating won't help. The
// exceptions are "too slow" and "too many requests". Redirects are never
// followed, so they are final too.
const isRetryableStatus = (status) => status === 408 || status === 429 || status >= 500;

// `result` has httpStatus when the endpoint answered, otherwise `retryable`
// says whether the failure (a timeout, a refused connection) may be temporary.
const decide = ({ attempt, httpStatus, retryable, retryAfter }, { random = Math.random, now } = {}) => {
  if (httpStatus >= 200 && httpStatus < 300) return { status: "SUCCESS" };

  const canRetry = httpStatus ? isRetryableStatus(httpStatus) : retryable;
  if (!canRetry) return { status: "FAILED" };
  if (attempt >= MAX_ATTEMPTS) return { status: "DLQ" };

  const requested = httpStatus === 429 ? parseRetryAfter(retryAfter, now) : null;
  const base = Math.min(requested ?? DELAYS_SECONDS[attempt - 1], MAX_DELAY_SECONDS);
  // Up to 10% extra, so deliveries that failed together don't all come back together.
  return { status: "RETRYING", delaySeconds: base * (1 + random() * 0.1) };
};

module.exports = { decide, parseRetryAfter, MAX_ATTEMPTS, DELAYS_SECONDS, MAX_DELAY_SECONDS };
