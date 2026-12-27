// Runs the real API against a real Postgres. Kafka and Redis are replaced with
// in-memory stand-ins, so `docker compose up -d db` is all the tests need.
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { Client } = require("pg");

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || "postgres://postgres:postgres@127.0.0.1:5432/devflow_test";

const databaseName = new URL(TEST_DATABASE_URL).pathname.slice(1);
if (!/^[a-z0-9_]+_test$/.test(databaseName)) {
  throw new Error(`Refusing to run tests on "${databaseName}": the database name must end in _test`);
}

// Must be set before any src/ module loads: dotenv never overrides these.
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = "test-secret";
process.env.REDIS_URL = "redis://127.0.0.1:6379";
process.env.RATE_LIMIT_MAX = "5";
process.env.RATE_LIMIT_WINDOW_SECONDS = "3600";
process.env.EVENT_PUBLISH_WAIT_MS = "200";
process.env.ENDPOINT_SECRET_KEY = "ab".repeat(32);
// Set rather than deleted, or a developer's own .env would fill it in again.
process.env.ALLOW_INSECURE_ENDPOINTS = "false";
process.env.KAFKAJS_NO_PARTITIONER_WARNING = "1";

const { pool } = require("../src/configs/db");
const { redis } = require("../src/configs/redis");
const kafkaProducer = require("../src/services/kafkaProducerService");
const app = require("../src/app");

const cache = new Map();
redis.get = async (key) => cache.get(key) ?? null;
redis.set = async (key, value) => cache.set(key, String(value));
redis.incr = async (key) => {
  const next = Number(cache.get(key) || 0) + 1;
  cache.set(key, String(next));
  return next;
};
redis.expire = async () => 1;
redis.del = async (key) => Number(cache.delete(key));

// Tests must not depend on real DNS.
const dns = require("node:dns/promises");
const hosts = {
  "hooks.example.com": ["93.184.215.14"],
  "internal.example.com": ["10.0.0.5"],
  "mixed.example.com": ["93.184.215.14", "127.0.0.1"],
  localhost: ["127.0.0.1"],
};
dns.lookup = async (hostname) => {
  if (!hosts[hostname]) throw new Error("ENOTFOUND");
  return hosts[hostname].map((address) => ({ address, family: 4 }));
};

const kafka = { mode: "up", published: [] };
kafkaProducer.publishEvent = async (event) => {
  if (kafka.mode === "down") throw new Error("Kafka is down");
  if (kafka.mode === "hanging") return new Promise(() => {});
  kafka.published.push(event.id);
};

let server;
let baseUrl;

const start = async () => {
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.href });
  await admin.connect();
  const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
  if (rowCount === 0) await admin.query(`CREATE DATABASE ${databaseName}`);
  await admin.end();

  const root = path.join(__dirname, "..");
  execFileSync(path.join(root, "node_modules/.bin/node-pg-migrate"), ["up"], {
    cwd: root,
    env: process.env,
    stdio: "pipe",
  });

  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
};

const stop = async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
};

const reset = async () => {
  await pool.query("TRUNCATE users, organizations RESTART IDENTITY CASCADE");
  cache.clear();
  kafka.mode = "up";
  kafka.published = [];
};

const request = async (method, url, { token, body, headers } = {}) => {
  const res = await fetch(baseUrl + url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// A signed-up user with an organization and an API key.
const createTenant = async (name) => {
  const credentials = { name, email: `${name}@example.com`, password: "pass-word-1" };
  await request("POST", "/api/auth/register", { body: credentials });
  const { token } = (await request("POST", "/api/auth/login", { body: credentials })).body;
  const organization = (await request("POST", "/v1/organizations", { token, body: { name } })).body;
  const apiKey = (
    await request("POST", "/v1/api-keys", { token, body: { organizationId: organization.id, name: "key" } })
  ).body;
  return { token, organization, apiKey };
};

const sendEvent = (apiKey, body, idempotencyKey) =>
  request("POST", "/v1/events", {
    token: apiKey,
    body,
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
  });

module.exports = { start, stop, reset, request, createTenant, sendEvent, kafka, cache, hosts, pool };
