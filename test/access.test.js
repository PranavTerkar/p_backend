const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { start, stop, reset, request, createTenant, sendEvent, cache } = require("./helpers");

const EVENT = { type: "payment.completed", payload: { amount: 1 } };

before(start);
after(stop);
beforeEach(reset);

test("listing organizations returns only the ones the user belongs to", async () => {
  const acme = await createTenant("acme");
  await createTenant("globex");
  const second = await request("POST", "/v1/organizations", { token: acme.token, body: { name: "acme-two" } });

  const res = await request("GET", "/v1/organizations", { token: acme.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((o) => o.id), [acme.organization.id, second.body.id]);
});

test("dashboard routes need a login, and an API key is not one", async () => {
  const { apiKey } = await createTenant("acme");
  for (const token of [undefined, apiKey.key]) {
    assert.equal((await request("GET", "/v1/organizations", { token })).status, 401);
    assert.equal((await request("GET", "/v1/api-keys", { token })).status, 401);
    assert.equal((await request("DELETE", `/v1/api-keys/${apiKey.id}`, { token })).status, 401);
  }
});

test("listing API keys never exposes the key or its hash", async () => {
  const { token, organization, apiKey } = await createTenant("acme");
  const res = await request("GET", `/v1/api-keys?organizationId=${organization.id}`, { token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((k) => k.id), [apiKey.id]);
  assert.deepEqual(Object.keys(res.body[0]).sort(), [
    "created_at", "id", "last_used_at", "name", "organization_id", "revoked_at",
  ]);
});

test("a revoked key stops working at once and other keys keep working", async () => {
  const { token, organization, apiKey } = await createTenant("acme");
  const other = await request("POST", "/v1/api-keys", {
    token,
    body: { organizationId: organization.id, name: "other" },
  });
  assert.equal((await sendEvent(apiKey.key, EVENT)).status, 202);

  assert.equal((await request("DELETE", `/v1/api-keys/${apiKey.id}`, { token })).status, 204);
  assert.equal((await sendEvent(apiKey.key, EVENT)).status, 401);
  assert.equal((await sendEvent(other.body.key, EVENT)).status, 202);

  const list = async () => (await request("GET", `/v1/api-keys?organizationId=${organization.id}`, { token })).body;
  const revokedAt = (await list()).find((k) => k.id === apiKey.id).revoked_at;
  assert.ok(revokedAt);
  assert.equal((await request("DELETE", `/v1/api-keys/${apiKey.id}`, { token })).status, 204);
  assert.equal((await list()).find((k) => k.id === apiKey.id).revoked_at, revokedAt);
});

test("another organization's keys cannot be listed, created or revoked", async () => {
  const acme = await createTenant("acme");
  const globex = await createTenant("globex");
  const { token } = globex;

  assert.equal((await request("GET", `/v1/api-keys?organizationId=${acme.organization.id}`, { token })).status, 403);
  assert.equal(
    (await request("POST", "/v1/api-keys", { token, body: { organizationId: acme.organization.id, name: "x" } })).status,
    403
  );
  assert.equal((await request("DELETE", `/v1/api-keys/${acme.apiKey.id}`, { token })).status, 404);
  assert.equal((await sendEvent(acme.apiKey.key, EVENT)).status, 202);
});

test("malformed ids get a 400", async () => {
  const { token } = await createTenant("acme");
  assert.equal((await request("GET", "/v1/api-keys?organizationId=nope", { token })).status, 400);
  assert.equal((await request("DELETE", "/v1/api-keys/nope", { token })).status, 400);
});

test("the list of all users is no longer available", async () => {
  const { token } = await createTenant("acme");
  assert.equal((await request("GET", "/api/users", { token })).status, 404);
});

test("the health check answers without a login", async () => {
  const res = await request("GET", "/health");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: "ok" });
});

const { redis } = require("../src/configs/redis");
const { LOGIN_MAX_PER_EMAIL, REGISTER_MAX_PER_IP } = require("../src/services/rateLimitService");
const login = (email, password) => request("POST", "/api/auth/login", { body: { email, password } });

test("password guessing is stopped, also when sent all at once", async () => {
  await createTenant("acme");
  await createTenant("globex");
  const guesses = await Promise.all(
    Array.from({ length: LOGIN_MAX_PER_EMAIL + 5 }, (_, i) => login(i % 2 ? "acme@example.com" : "ACME@example.com", `guess-${i}`))
  );
  const count = (status) => guesses.filter((r) => r.status === status).length;
  assert.equal(count(401), LOGIN_MAX_PER_EMAIL);
  assert.equal(count(429), 5);

  assert.equal((await login("acme@example.com", "pass-word-1")).status, 429);
  assert.equal((await login("globex@example.com", "pass-word-1")).status, 200, "other accounts are unaffected");
  assert.ok(![...cache.keys()].some((key) => key.includes("example.com")), "no email addresses in Redis");
});

test("a correct login clears earlier mistakes", async () => {
  await createTenant("acme");
  for (let round = 0; round < 2; round++) {
    for (let i = 1; i < LOGIN_MAX_PER_EMAIL; i++) assert.equal((await login("acme@example.com", "wrong")).status, 401);
    assert.equal((await login("acme@example.com", "pass-word-1")).status, 200);
  }
});

test("sign-ups from one address are limited", async () => {
  const register = (i) =>
    request("POST", "/api/auth/register", { body: { name: "n", email: `u${i}@example.com`, password: "pass-word-1" } });
  for (let i = 0; i < REGISTER_MAX_PER_IP; i++) assert.equal((await register(i)).status, 201);
  assert.equal((await register("last")).status, 429);
});

test("login is refused while the limit cannot be checked, and odd input is a 400", async () => {
  await createTenant("acme");
  assert.equal((await login({ a: 1 }, "x")).status, 400);
  const { incr } = redis;
  redis.incr = async () => {
    throw new Error("Redis is down");
  };
  try {
    assert.equal((await login("acme@example.com", "pass-word-1")).status, 503);
  } finally {
    redis.incr = incr;
  }
});
