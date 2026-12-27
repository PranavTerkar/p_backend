const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { start, stop, reset, request, createTenant, sendEvent, cache, hosts, pool } = require("./helpers");
const { handleMessage } = require("../src/services/deliveryConsumerService");
const worker = require("../src/services/deliveryWorkerService");
const webhookSender = require("../src/services/webhookSender");

// Stands in for a customer's server. `respond` decides each answer.
let receiver;
let received = [];
let respond;

before(async () => {
  await start();
  receiver = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ url: req.url, headers: req.headers, body });
      respond(res);
    });
  });
  await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
});
after(async () => {
  receiver.closeAllConnections();
  receiver.close();
  await stop();
});
beforeEach(async () => {
  await reset();
  received = [];
  respond = (res) => res.end("ok");
  process.env.ALLOW_INSECURE_ENDPOINTS = "true";
});
afterEach(() => {
  process.env.ALLOW_INSECURE_ENDPOINTS = "false";
});

const answer = (status, headers) => (res) => res.writeHead(status, headers).end();

const createEndpoint = async (tenant, { path = "/hook", eventTypes = ["payment.completed"] } = {}) =>
  (
    await request("POST", "/v1/endpoints", {
      token: tenant.token,
      body: {
        organizationId: tenant.organization.id,
        name: path,
        url: `http://127.0.0.1:${receiver.address().port}${path}`,
        eventTypes,
      },
    })
  ).body;

// Sends an event and does what Kafka would: hand its id to the consumer.
const emit = async (tenant, payload = { amount: 4999 }, type = "payment.completed") => {
  cache.clear(); // the rate limit is not what these tests are about
  const res = await sendEvent(tenant.apiKey.key, { type, payload });
  assert.equal(res.status, 202);
  await handleMessage(JSON.stringify({ id: res.body.id }));
  return res.body.id;
};

const makeDue = () => pool.query("UPDATE deliveries SET next_attempt_at = now() WHERE next_attempt_at IS NOT NULL");
const deliveries = async (tenant, query = "") =>
  (await request("GET", `/v1/deliveries?organizationId=${tenant.organization.id}${query}`, { token: tenant.token })).body;
const patch = (tenant, id, body) => request("PATCH", `/v1/endpoints/${id}`, { token: tenant.token, body });
const replay = (tenant, id, body) => request("POST", `/v1/events/${id}/replay`, { token: tenant.token, body });

const setup = async () => {
  const acme = await createTenant("acme");
  return { acme, endpoint: await createEndpoint(acme) };
};

test("an event reaches every subscribed endpoint once, even if Kafka repeats it", async () => {
  const { acme } = await setup();
  await createEndpoint(acme, { path: "/second" });
  await createEndpoint(acme, { path: "/other-type", eventTypes: ["refund.created"] });
  await createEndpoint(await createTenant("globex"), { path: "/other-tenant" });

  const id = await emit(acme);
  assert.equal(await handleMessage(JSON.stringify({ id })), 0);
  await worker.runOnce();
  await worker.runOnce();
  assert.deepEqual(received.map((r) => r.url).sort(), ["/hook", "/second"]);
  assert.deepEqual((await deliveries(acme)).map((d) => d.status), ["SUCCESS", "SUCCESS"]);
});

test("disabled endpoints and endpoints newer than the event get nothing", async () => {
  const { acme, endpoint } = await setup();
  await patch(acme, endpoint.id, { status: "DISABLED" });
  const { id } = (await sendEvent(acme.apiKey.key, { type: "payment.completed", payload: {} })).body;
  await createEndpoint(acme, { path: "/newer" });
  assert.equal(await handleMessage(JSON.stringify({ id })), 0);
});

test("unusable Kafka messages are skipped", async () => {
  for (const value of [undefined, "not json", "null", "{}", '{"id":"x"}']) assert.equal(await handleMessage(value), 0);
});

test("the customer can verify the signature, also during a secret rotation", async () => {
  const { acme, endpoint } = await setup();
  const id = await emit(acme, { amount: 4999, note: "héllo" });
  await worker.runOnce();
  const { headers, body } = received[0];
  const signatureWith = (secret, r) =>
    `v1=${crypto.createHmac("sha256", secret).update(`${r.headers["x-devflow-timestamp"]}.${r.body}`).digest("hex")}`;

  assert.equal(headers["x-devflow-signature"], signatureWith(endpoint.secret, received[0]));
  assert.equal(headers["x-devflow-event-id"], id);
  assert.ok(Math.abs(Date.now() / 1000 - Number(headers["x-devflow-timestamp"])) < 5);
  const sent = JSON.parse(body);
  assert.equal(sent.id, id);
  assert.equal(sent.type, "payment.completed");
  assert.deepEqual(sent.data, { amount: 4999, note: "héllo" });

  const rotated = await request("POST", `/v1/endpoints/${endpoint.id}/rotate-secret`, { token: acme.token });
  await emit(acme);
  await worker.runOnce();
  assert.deepEqual(received[1].headers["x-devflow-signature"].split(","), [
    signatureWith(rotated.body.secret, received[1]),
    signatureWith(endpoint.secret, received[1]),
  ]);
});

test("a failing delivery is retried with the same body until it works", async () => {
  const { acme } = await setup();
  await emit(acme);
  respond = answer(500);
  await worker.runOnce();
  const [waiting] = await deliveries(acme);
  assert.equal(waiting.status, "RETRYING");
  const wait = new Date(waiting.nextAttemptAt) - Date.now();
  assert.ok(wait > 3000 && wait < 6000, `${wait}`);

  await worker.runOnce();
  assert.equal(received.length, 1, "not before it is due");

  respond = answer(200);
  await makeDue();
  await worker.runOnce();
  const [done] = await deliveries(acme);
  assert.equal(done.status, "SUCCESS");
  assert.deepEqual(done.attempts.map((a) => [a.number, a.status, a.httpStatus]), [[1, "FAILED", 500], [2, "SUCCESS", 200]]);
  assert.equal(received[0].body, received[1].body);
  assert.equal(received[0].headers["x-devflow-delivery-id"], received[1].headers["x-devflow-delivery-id"]);
});

test("after five failed attempts a delivery goes to the DLQ and stops", async () => {
  const { acme } = await setup();
  await emit(acme);
  respond = answer(503);
  for (let i = 0; i < 7; i++) {
    await makeDue();
    await worker.runOnce();
  }
  assert.equal(received.length, 5);
  const [d] = await deliveries(acme);
  assert.equal(d.status, "DLQ");
  assert.equal(d.nextAttemptAt, null);
  assert.ok(d.completedAt);
});

test("a rejection or a redirect fails at once and is not followed", async () => {
  const { acme } = await setup();
  for (const code of [400, 302]) {
    received = [];
    respond = answer(code, { Location: "/elsewhere" });
    await emit(acme);
    await worker.runOnce();
    assert.deepEqual(received.map((r) => r.url), ["/hook"]);
    assert.equal((await deliveries(acme))[0].status, "FAILED");
  }
});

test("timeouts and refused connections are temporary failures", async () => {
  respond = () => {};
  const url = `http://127.0.0.1:${receiver.address().port}/`;
  const slow = await webhookSender.send({ url, headers: {}, body: "{}", timeoutMs: 100 });
  assert.equal(slow.retryable, true);
  assert.match(slow.error, /No response within/);
  const refused = await webhookSender.send({ url: "http://127.0.0.1:1/", headers: {}, body: "{}" });
  assert.equal(refused.retryable, true);
  assert.match(refused.error, /ECONNREFUSED/);
});

test("a host that now points at a private address is refused when sending", async () => {
  process.env.ALLOW_INSECURE_ENDPOINTS = "false";
  const send = () => webhookSender.send({ url: "https://hooks.example.com/", headers: {}, body: "{}", timeoutMs: 200 });
  const original = hosts["hooks.example.com"];
  try {
    hosts["hooks.example.com"] = ["127.0.0.1"];
    const blocked = await send();
    assert.equal(blocked.retryable, false);
    assert.match(blocked.error, /public internet address/);
    delete hosts["hooks.example.com"];
    assert.equal((await send()).retryable, true, "a DNS failure may be temporary");
  } finally {
    hosts["hooks.example.com"] = original;
  }
});

test("workers running together never take the same delivery", async () => {
  const { acme } = await setup();
  for (let i = 0; i < 8; i++) await emit(acme, { i });
  await Promise.all([1, 2, 3, 4].map(() => worker.runOnce({ limit: 5 })));
  while ((await worker.runOnce()).length > 0);
  const ids = received.map((r) => r.headers["x-devflow-delivery-id"]);
  assert.equal(ids.length, 8);
  assert.equal(new Set(ids).size, 8);
});

test("a slow endpoint gets a few places at a time, and never another endpoint's", async () => {
  const { acme, endpoint } = await setup();
  for (let i = 0; i < 12; i++) await emit(acme, { i });
  const globex = await createTenant("globex");
  const other = await createEndpoint(globex, { path: "/other" });
  await emit(globex);

  // Four workers at once, none of which finishes a send.
  const claims = await Promise.all([1, 2, 3, 4].map(() => worker.claimDue(10)));
  const sending = claims.flat();
  const to = (id) => sending.filter((d) => d.endpoint_id === id).length;
  assert.equal(to(endpoint.id), worker.PER_ENDPOINT);
  assert.equal(to(other.id), 1, "newest of all, but not stuck behind the backlog");
  assert.deepEqual(await worker.claimDue(10), []);

  await worker.deliver(sending.find((d) => d.endpoint_id === endpoint.id));
  assert.equal((await worker.claimDue(10)).length, 1, "a finished send frees one place");
});

test("a delivery whose worker died is picked up again after its lease", async () => {
  const { acme } = await setup();
  await emit(acme);
  const [lost] = await worker.claimDue(10);
  assert.deepEqual(await worker.claimDue(10), [], "still leased");

  await makeDue();
  await worker.runOnce();
  // The first worker was only slow. Its late result must not change anything.
  respond = answer(500);
  await worker.deliver(lost);
  const [d] = await deliveries(acme);
  assert.equal(d.status, "SUCCESS");
  assert.deepEqual(d.attempts.map((a) => a.status), ["UNKNOWN", "SUCCESS"]);
});

test("dying during the last attempt ends in the DLQ", async () => {
  const { acme } = await setup();
  await emit(acme);
  for (let i = 0; i < 5; i++) {
    assert.equal((await worker.claimDue(10)).length, 1);
    await makeDue();
  }
  assert.deepEqual(await worker.claimDue(10), []);
  assert.equal((await deliveries(acme))[0].status, "DLQ");
});

test("waiting deliveries are cancelled when their endpoint is disabled or deleted", async () => {
  const { acme, endpoint } = await setup();
  const second = await createEndpoint(acme, { path: "/second" });
  await emit(acme);
  await patch(acme, endpoint.id, { status: "DISABLED" });
  await request("DELETE", `/v1/endpoints/${second.id}`, { token: acme.token });
  await worker.runOnce();
  assert.equal(received.length, 0);
  assert.deepEqual((await deliveries(acme)).map((d) => d.status), ["CANCELLED", "CANCELLED"]);
});

test("five dead deliveries in a row disable the endpoint, and enabling it starts over", async () => {
  const { acme, endpoint } = await setup();
  respond = answer(500);
  const failForGood = async () => {
    await emit(acme);
    await pool.query("UPDATE deliveries SET attempt_count = 4 WHERE status = 'PENDING'");
    await worker.runOnce();
  };
  const status = async () =>
    (await request("GET", `/v1/endpoints/${endpoint.id}`, { token: acme.token })).body.status;

  for (let i = 0; i < 4; i++) await failForGood();
  assert.equal(await status(), "ACTIVE");
  await failForGood();
  assert.equal(await status(), "DISABLED");
  const { rows } = await pool.query("SELECT actor_type FROM audit_logs WHERE action = 'endpoint.auto_disabled'");
  assert.deepEqual(rows, [{ actor_type: "system" }]);

  await patch(acme, endpoint.id, { status: "ACTIVE" });
  await failForGood();
  assert.equal(await status(), "ACTIVE");
});

test("a replay sends again and keeps the old history", async () => {
  const { acme, endpoint } = await setup();
  const second = await createEndpoint(acme, { path: "/second" });
  respond = answer(400);
  const id = await emit(acme);
  await worker.runOnce();
  respond = answer(200);

  const one = await replay(acme, id, { endpointId: endpoint.id });
  assert.equal(one.status, 202);
  assert.equal(one.body.deliveryIds.length, 1);
  assert.equal((await replay(acme, id)).body.deliveryIds.length, 2);
  await worker.runOnce();

  const all = await deliveries(acme, `&eventId=${id}`);
  assert.equal(all.filter((d) => d.isReplay && d.status === "SUCCESS").length, 3);
  assert.equal(all.filter((d) => !d.isReplay && d.status === "FAILED").length, 2);
  assert.equal((await deliveries(acme, `&endpointId=${second.id}`)).length, 2);

  await patch(acme, endpoint.id, { status: "DISABLED" });
  assert.equal((await replay(acme, id, { endpointId: endpoint.id })).status, 409);
});

test("a test event goes to that endpoint only", async () => {
  const { acme, endpoint } = await setup();
  await createEndpoint(acme, { path: "/second" });
  const sendTest = () => request("POST", `/v1/endpoints/${endpoint.id}/test`, { token: acme.token });
  const res = await sendTest();
  assert.equal(res.status, 202);
  await worker.runOnce();
  assert.deepEqual(received.map((r) => r.url), ["/hook"]);
  assert.equal(JSON.parse(received[0].body).type, "devflow.test");
  const one = await request("GET", `/v1/deliveries/${res.body.deliveryId}`, { token: acme.token });
  assert.equal(one.body.status, "SUCCESS");

  await patch(acme, endpoint.id, { status: "DISABLED" });
  assert.equal((await sendTest()).status, 409);
  assert.equal((await pool.query("SELECT 1 FROM events")).rowCount, 1, "a refused test leaves no event behind");
});

test("organizations cannot see or replay each other's deliveries", async () => {
  const { acme, endpoint } = await setup();
  const globex = await createTenant("globex");
  const id = await emit(acme);
  const [delivery] = await deliveries(acme);
  const as = (method, url, body) => request(method, url, { token: globex.token, body });

  assert.equal((await as("GET", `/v1/deliveries?organizationId=${acme.organization.id}`)).status, 403);
  assert.deepEqual(await deliveries(globex, `&eventId=${id}`), []);
  assert.equal((await as("GET", `/v1/deliveries/${delivery.id}`)).status, 404);
  assert.equal((await as("POST", `/v1/events/${id}/replay`)).status, 404);
  assert.equal((await as("POST", `/v1/endpoints/${endpoint.id}/test`)).status, 404);

  const own = await emit(globex);
  assert.equal((await replay(globex, own, { endpointId: endpoint.id })).status, 409);
  assert.equal((await request("GET", `/v1/deliveries/${delivery.id}`)).status, 401);
  assert.equal((await as("GET", "/v1/deliveries/nope")).status, 400);
});
