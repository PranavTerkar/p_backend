const { test } = require("node:test");
const assert = require("node:assert/strict");
const { decide, parseRetryAfter } = require("../src/utils/retryPolicy");

const plain = { random: () => 0 };

test("temporary failures wait 5s, 30s, 5m and 30m, then go to the DLQ", () => {
  const steps = [1, 2, 3, 4, 5].map((attempt) => decide({ attempt, httpStatus: 503 }, plain));
  assert.deepEqual(steps.map((s) => s.delaySeconds), [5, 30, 300, 1800, undefined]);
  assert.deepEqual(steps.map((s) => s.status), ["RETRYING", "RETRYING", "RETRYING", "RETRYING", "DLQ"]);
});

test("the response status decides whether to retry", () => {
  const status = (httpStatus) => decide({ attempt: 1, httpStatus }).status;
  for (const code of [200, 201, 204]) assert.equal(status(code), "SUCCESS", code);
  for (const code of [408, 429, 500, 502, 503, 504]) assert.equal(status(code), "RETRYING", code);
  for (const code of [301, 302, 400, 401, 403, 404, 410, 422]) assert.equal(status(code), "FAILED", code);
});

test("without a response, only temporary failures are retried", () => {
  assert.equal(decide({ attempt: 1, retryable: true }).status, "RETRYING");
  assert.equal(decide({ attempt: 5, retryable: true }).status, "DLQ");
  assert.equal(decide({ attempt: 1, retryable: false }).status, "FAILED");
});

test("Retry-After on a 429 replaces the delay, up to 30 minutes", () => {
  const delay = (retryAfter, httpStatus = 429) => decide({ attempt: 1, httpStatus, retryAfter }, plain).delaySeconds;
  assert.equal(delay("120"), 120);
  assert.equal(delay("999999"), 1800);
  assert.equal(delay("soon"), 5);
  assert.equal(delay("120", 503), 5);
  assert.equal(parseRetryAfter("Thu, 01 Jan 2026 00:01:00 GMT", Date.parse("2026-01-01T00:00:00Z")), 60);
});

test("jitter adds at most 10%", () => {
  assert.equal(decide({ attempt: 2, httpStatus: 500 }, { random: () => 1 }).delaySeconds, 33);
});
