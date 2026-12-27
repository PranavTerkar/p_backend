const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { start, stop, reset, request, createTenant, sendEvent, kafka, pool } = require("./helpers");
const { sweepOnce } = require("../src/services/eventSweeperService");

const EVENT = { type: "payment.completed", payload: { paymentId: "pay_1", amount: 4999 } };

const storedEvents = async () => (await pool.query("SELECT * FROM events ORDER BY created_at")).rows;

before(start);
after(stop);
beforeEach(reset);

test("an accepted event is saved and published", async () => {
  const { apiKey } = await createTenant("acme");
  const res = await sendEvent(apiKey.key, EVENT);

  assert.equal(res.status, 202);
  assert.deepEqual(kafka.published, [res.body.id]);
  assert.ok((await storedEvents())[0].published_at);
});

test("invalid events and unknown API keys are rejected", async () => {
  const { apiKey } = await createTenant("acme");
  assert.equal((await sendEvent(apiKey.key, { payload: {} })).status, 400);
  assert.equal((await sendEvent(apiKey.key, { type: "Not Valid", payload: {} })).status, 400);
  assert.equal((await sendEvent("dfk_wrong", EVENT)).status, 401);
  assert.equal((await storedEvents()).length, 0);
});

test("an event sent while Kafka is down is accepted once and published after recovery", async () => {
  const { apiKey } = await createTenant("acme");
  kafka.mode = "down";
  const res = await sendEvent(apiKey.key, EVENT);

  assert.equal(res.status, 202);
  assert.equal((await storedEvents())[0].published_at, null);
  assert.equal(await sweepOnce({ graceSeconds: 0 }), 0);

  kafka.mode = "up";
  assert.equal(await sweepOnce({ graceSeconds: 0 }), 1);
  assert.equal(await sweepOnce({ graceSeconds: 0 }), 0);
  assert.deepEqual(kafka.published, [res.body.id]);
  assert.ok((await storedEvents())[0].published_at);
});

test("a hanging Kafka does not hold up the response", async () => {
  const { apiKey } = await createTenant("acme");
  kafka.mode = "hanging";
  const startedAt = Date.now();
  assert.equal((await sendEvent(apiKey.key, EVENT)).status, 202);
  assert.ok(Date.now() - startedAt < 2000);
});

test("the sweeper leaves very recent events to the original request", async () => {
  const { apiKey } = await createTenant("acme");
  kafka.mode = "down";
  await sendEvent(apiKey.key, EVENT);
  kafka.mode = "up";
  assert.equal(await sweepOnce({ graceSeconds: 30 }), 0);
});

test("two sweepers running together publish each event once", async () => {
  const { apiKey } = await createTenant("acme");
  kafka.mode = "down";
  for (let i = 0; i < 5; i++) await sendEvent(apiKey.key, EVENT);
  kafka.mode = "up";
  await Promise.all([sweepOnce({ graceSeconds: 0 }), sweepOnce({ graceSeconds: 0 })]);
  assert.equal(kafka.published.length, 5);
  assert.equal(new Set(kafka.published).size, 5);
});

test("repeating a request with the same Idempotency-Key returns the same event", async () => {
  const { apiKey } = await createTenant("acme");
  const first = await sendEvent(apiKey.key, EVENT, "key-1");
  const second = await sendEvent(apiKey.key, EVENT, "key-1");

  assert.equal(second.status, 202);
  assert.equal(second.body.id, first.body.id);
  assert.equal((await storedEvents()).length, 1);
  assert.equal(kafka.published.length, 1);
});

for (const cached of [true, false]) {
  test(`an Idempotency-Key reused for a different event is a 409 (${cached ? "cached" : "database"} lookup)`, async () => {
    const { apiKey, organization } = await createTenant("acme");
    await sendEvent(apiKey.key, EVENT, "key-1");
    if (!cached) {
      // Point the cache at nothing, so the unique index has to catch it.
      const { redis } = require("../src/configs/redis");
      await redis.set(`idempotency:${organization.id}:key-1`, "00000000-0000-0000-0000-000000000000");
    }

    assert.equal((await sendEvent(apiKey.key, { ...EVENT, type: "payment.failed" }, "key-1")).status, 409);
    assert.equal((await sendEvent(apiKey.key, { ...EVENT, payload: { amount: 1 } }, "key-1")).status, 409);
    assert.equal((await storedEvents()).length, 1);
  });
}

test("requests over the rate limit get a 429", async () => {
  const { apiKey } = await createTenant("acme");
  for (let i = 0; i < 5; i++) assert.equal((await sendEvent(apiKey.key, EVENT)).status, 202);
  assert.equal((await sendEvent(apiKey.key, EVENT)).status, 429);
});

test("organizations cannot see each other's events or share idempotency keys", async () => {
  const acme = await createTenant("acme");
  const globex = await createTenant("globex");
  const acmeEvent = await sendEvent(acme.apiKey.key, EVENT, "same-key");
  const globexEvent = await sendEvent(globex.apiKey.key, { ...EVENT, payload: { other: true } }, "same-key");
  assert.equal(globexEvent.status, 202);
  assert.notEqual(globexEvent.body.id, acmeEvent.body.id);

  const own = await request("GET", `/v1/events?organizationId=${acme.organization.id}`, { token: acme.token });
  assert.deepEqual(own.body.map((e) => e.id), [acmeEvent.body.id]);

  const other = await request("GET", `/v1/events?organizationId=${acme.organization.id}`, { token: globex.token });
  assert.equal(other.status, 403);
});

test("losing idle database connections does not stop the server", async () => {
  await pool.query("SELECT 1");
  const { Client } = require("pg");
  const other = new Client({ connectionString: process.env.DATABASE_URL });
  await other.connect();
  await other.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()"
  );
  await other.end();
  // Every pooled connection was dropped. Wait until the pool has noticed them all.
  while (pool.totalCount > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await request("GET", "/health")).status, 200);
});
