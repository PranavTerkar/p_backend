const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { start, stop, reset, request, createTenant, pool } = require("./helpers");
const secretBox = require("../src/utils/secretBox");
const { isPublicAddress } = require("../src/utils/endpointUrl");

before(start);
after(stop);
beforeEach(reset);

const URL_OK = "https://hooks.example.com/devflow";

const create = (tenant, overrides = {}) =>
  request("POST", "/v1/endpoints", {
    token: tenant.token,
    body: {
      organizationId: tenant.organization.id,
      name: "Billing",
      url: URL_OK,
      eventTypes: ["payment.completed"],
      ...overrides,
    },
  });

const list = (tenant, organizationId = tenant.organization.id) =>
  request("GET", `/v1/endpoints?organizationId=${organizationId}`, { token: tenant.token });

const auditActions = async () =>
  (await pool.query("SELECT action FROM audit_logs ORDER BY created_at")).rows.map((r) => r.action);

test("creating an endpoint returns its secret once and stores it encrypted", async () => {
  const acme = await createTenant("acme");
  const res = await create(acme, { eventTypes: ["refund.created", "payment.completed", "refund.created"] });
  assert.equal(res.status, 201);
  assert.match(res.body.secret, /^whsec_/);
  assert.equal(res.body.status, "ACTIVE");
  assert.deepEqual(res.body.eventTypes, ["payment.completed", "refund.created"]);

  const listed = (await list(acme)).body;
  const { secret, ...withoutSecret } = res.body;
  assert.deepEqual(listed, [withoutSecret]);
  const one = await request("GET", `/v1/endpoints/${res.body.id}`, { token: acme.token });
  assert.deepEqual(one.body, withoutSecret);

  const { rows } = await pool.query("SELECT encrypted_secret FROM endpoint_secrets");
  assert.ok(!rows[0].encrypted_secret.includes(secret));
  assert.equal(secretBox.decrypt(rows[0].encrypted_secret, res.body.id), secret);
  assert.throws(() => secretBox.decrypt(rows[0].encrypted_secret, "another-endpoint"));
});

test("invalid input is rejected", async () => {
  const acme = await createTenant("acme");
  for (const bad of [
    { name: "  " },
    { eventTypes: [] },
    { eventTypes: ["Not Valid"] },
    { url: "nope" },
    { organizationId: "nope" },
  ]) {
    const res = await create(acme, bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.ok(res.body.message);
  }
  assert.equal((await list(acme)).body.length, 0);
});

test("URLs that are not public https addresses are rejected", async () => {
  const acme = await createTenant("acme");
  const { body } = await create(acme);
  for (const url of [
    "http://hooks.example.com",
    "ftp://hooks.example.com",
    "https://user:pass@hooks.example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://2130706433",
    "https://0x7f.1",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]",
    "https://[::ffff:10.0.0.1]",
    "https://internal.example.com",
    "https://mixed.example.com",
    "https://unknown.example.com",
  ]) {
    assert.equal((await create(acme, { url })).status, 400, url);
    const patch = await request("PATCH", `/v1/endpoints/${body.id}`, { token: acme.token, body: { url } });
    assert.equal(patch.status, 400, url);
  }
  assert.equal((await list(acme)).body[0].url, URL_OK);
});

test("private and reserved addresses are recognized", () => {
  for (const a of ["10.1.2.3", "172.31.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fd00::1", "ff02::1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "x"]) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicAddress(a), true, a);
  }
});

test("an endpoint can be edited, disabled and enabled", async () => {
  const acme = await createTenant("acme");
  const { body: endpoint } = await create(acme);
  const patch = (body) => request("PATCH", `/v1/endpoints/${endpoint.id}`, { token: acme.token, body });

  const edited = await patch({ name: "Refunds", eventTypes: ["refund.created"] });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.name, "Refunds");
  assert.equal(edited.body.url, URL_OK);
  assert.deepEqual(edited.body.eventTypes, ["refund.created"]);

  const disabled = await patch({ status: "DISABLED" });
  assert.equal(disabled.body.status, "DISABLED");
  assert.deepEqual(disabled.body.eventTypes, ["refund.created"]);
  assert.equal((await patch({ status: "ACTIVE" })).body.status, "ACTIVE");

  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ status: "PAUSED" })).status, 400);
});

test("deleting hides an endpoint but keeps its delivery history", async () => {
  const acme = await createTenant("acme");
  const { body: endpoint } = await create(acme);
  await pool.query(
    `WITH e AS (INSERT INTO events (organization_id, type, payload) VALUES ($1, 'a', '{}') RETURNING id)
     INSERT INTO deliveries (event_id, endpoint_id) SELECT id, $2 FROM e`,
    [acme.organization.id, endpoint.id]
  );
  const call = (method, suffix = "", body) =>
    request(method, `/v1/endpoints/${endpoint.id}${suffix}`, { token: acme.token, body });

  assert.equal((await call("DELETE")).status, 204);
  assert.deepEqual((await list(acme)).body, []);
  assert.equal((await call("GET")).status, 404);
  assert.equal((await call("PATCH", "", { name: "x" })).status, 404);
  assert.equal((await call("POST", "/rotate-secret")).status, 404);
  assert.equal((await call("DELETE")).status, 404);
  assert.equal((await pool.query("SELECT 1 FROM deliveries")).rowCount, 1);
  assert.deepEqual(await auditActions(), ["endpoint.created", "endpoint.deleted"]);
});

test("rotating returns a new secret and keeps the old one valid for a day", async () => {
  const acme = await createTenant("acme");
  const { body: endpoint } = await create(acme);
  const rotate = () => request("POST", `/v1/endpoints/${endpoint.id}/rotate-secret`, { token: acme.token });
  const res = await rotate();
  assert.equal(res.status, 200);
  assert.notEqual(res.body.secret, endpoint.secret);
  const hours = (new Date(res.body.previousSecretExpiresAt) - Date.now()) / 3600000;
  assert.ok(hours > 23.9 && hours < 24.1);

  // Rotations at the same moment must not clash or leave two current secrets.
  const both = await Promise.all([rotate(), rotate()]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  const { rows } = await pool.query("SELECT version, revoked_at FROM endpoint_secrets ORDER BY version");
  assert.deepEqual(rows.map((r) => r.version), [1, 2, 3, 4]);
  assert.deepEqual(rows.map((r) => r.revoked_at === null), [false, false, false, true]);
});

test("organizations cannot touch each other's endpoints", async () => {
  const acme = await createTenant("acme");
  const globex = await createTenant("globex");
  const { body: endpoint } = await create(acme);
  const call = (method, suffix = "", body) =>
    request(method, `/v1/endpoints/${endpoint.id}${suffix}`, { token: globex.token, body });

  assert.equal((await list(globex, acme.organization.id)).status, 403);
  assert.equal((await create(globex, { organizationId: acme.organization.id })).status, 403);
  assert.equal((await call("GET")).status, 404);
  assert.equal((await call("PATCH", "", { name: "x" })).status, 404);
  assert.equal((await call("DELETE")).status, 404);
  assert.equal((await call("POST", "/rotate-secret")).status, 404);
  assert.deepEqual((await list(globex)).body, []);
  assert.equal((await list(acme)).body[0].name, "Billing");
});

test("endpoint routes need a login, and an API key is not one", async () => {
  const acme = await createTenant("acme");
  for (const token of [undefined, acme.apiKey.key]) {
    assert.equal((await request("GET", "/v1/endpoints", { token })).status, 401);
    assert.equal((await request("POST", "/v1/endpoints", { token, body: {} })).status, 401);
  }
});

test("without an encryption key nothing is saved", async () => {
  const acme = await createTenant("acme");
  const key = process.env.ENDPOINT_SECRET_KEY;
  delete process.env.ENDPOINT_SECRET_KEY;
  try {
    assert.equal((await create(acme)).status, 503);
  } finally {
    process.env.ENDPOINT_SECRET_KEY = key;
  }
  assert.deepEqual((await list(acme)).body, []);
});
