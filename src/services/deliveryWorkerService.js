const auditLogSchema = require("../models/auditLogSchema");
const deliverySchema = require("../models/deliverySchema");
const endpointSchema = require("../models/endpointSchema");
const webhookSender = require("./webhookSender");
const { decide, MAX_ATTEMPTS } = require("../utils/retryPolicy");
const secretBox = require("../utils/secretBox");
const { sign } = require("../utils/webhookSignature");
const withTransaction = require("../utils/withTransaction");

const POLL_MS = Number(process.env.DELIVERY_POLL_MS || 1000);
const CONCURRENCY = Number(process.env.DELIVERY_CONCURRENCY || 10);
// Stops one slow endpoint from taking every slot.
const PER_ENDPOINT = Number(process.env.DELIVERY_CONCURRENCY_PER_ENDPOINT || 3);
// Must outlast the slowest possible send (DNS lookup plus request timeout), or a
// second worker would repeat a delivery that is still running.
const LEASE_SECONDS = Math.max(60, (webhookSender.TIMEOUT_MS / 1000) * 3);
const AUTO_DISABLE_AFTER = 5;

const giveUp = async ({ id, endpoint_id: endpointId, organization_id: organizationId }, client) => {
  if (!(await endpointSchema.disableIfFailing(endpointId, AUTO_DISABLE_AFTER, client))) return;
  await auditLogSchema.record(client, {
    organizationId,
    actorType: "system",
    userId: "delivery-worker",
    action: "endpoint.auto_disabled",
    resourceType: "endpoint",
    resourceId: endpointId,
    metadata: { deliveryId: id, consecutiveFailures: AUTO_DISABLE_AFTER },
  });
};

// Takes due deliveries and returns the ones to send. The transaction ends before
// anything is sent, so a slow endpoint never holds a database lock.
const claimDue = (limit, perEndpoint = PER_ENDPOINT) =>
  withTransaction(async (client) => {
    const claimed = [];
    for (const delivery of await deliverySchema.lockDue({ limit, perEndpoint }, client)) {
      if (delivery.status === "PROCESSING") await deliverySchema.closeAbandonedAttempt(delivery.id, client);

      if (!delivery.endpoint_active) {
        await deliverySchema.close(delivery.id, "CANCELLED", client);
      } else if (delivery.attempt_count >= MAX_ATTEMPTS) {
        // The worker died during the last attempt. Crashes use up attempts too,
        // so a delivery that crashes workers can't do it forever.
        await deliverySchema.close(delivery.id, "DLQ", client);
        await giveUp(delivery, client);
      } else {
        const attempt = delivery.attempt_count + 1;
        await deliverySchema.startAttempt({ id: delivery.id, attempt, leaseSeconds: LEASE_SECONDS }, client);
        claimed.push({ ...delivery, attempt });
      }
    }
    return claimed;
  });

const buildRequest = async (delivery) => {
  const encrypted = await endpointSchema.listValidSecrets(delivery.endpoint_id);
  const secrets = encrypted.map((box) => secretBox.decrypt(box, delivery.endpoint_id));
  if (secrets.length === 0) throw new Error("Endpoint has no signing secret");

  // Identical on every attempt, because events never change.
  const body = JSON.stringify({
    id: delivery.event_id,
    type: delivery.event_type,
    tenantId: delivery.organization_id,
    timestamp: delivery.event_created_at,
    data: delivery.payload,
  });
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    url: delivery.url,
    body,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "DevFlow-Webhooks/1.0",
      "X-DevFlow-Event-ID": delivery.event_id,
      "X-DevFlow-Delivery-ID": delivery.id,
      "X-DevFlow-Timestamp": String(timestamp),
      "X-DevFlow-Signature": sign({ secrets, timestamp, body }),
    },
  };
};

const deliver = async (delivery) => {
  const startedAt = Date.now();
  let result;
  try {
    result = await webhookSender.send(await buildRequest(delivery));
  } catch (err) {
    // Our own fault (a missing key, the database), so try again later.
    console.error(`Delivery ${delivery.id} could not be sent:`, err.message);
    result = { error: "DevFlow could not prepare this request", retryable: true };
  }
  const durationMs = Date.now() - startedAt;
  const { status, delaySeconds } = decide({ attempt: delivery.attempt, ...result });

  await withTransaction(async (client) => {
    const { id, attempt } = delivery;
    if (!(await deliverySchema.finishAttempt({ id, attempt, status, delaySeconds }, client))) return;
    await deliverySchema.recordAttempt(
      { id, attempt, httpStatus: result.httpStatus, error: result.error, durationMs, succeeded: status === "SUCCESS" },
      client
    );
    if (status === "DLQ") await giveUp(delivery, client);
  });
  return status;
};

// Claims and finishes one batch.
const runOnce = async ({ limit = CONCURRENCY } = {}) => Promise.all((await claimDue(limit)).map(deliver));

// Keeps up to CONCURRENCY sends going. A free slot is refilled as soon as it
// opens, so one slow endpoint doesn't hold up the rest of its batch.
const startDeliveryWorker = () => {
  const inFlight = new Set();
  let stopped = false;
  let wake = () => {};

  const pause = () =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, POLL_MS);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const loop = (async () => {
    while (!stopped) {
      const free = CONCURRENCY - inFlight.size;
      let claimed = [];
      try {
        if (free > 0) claimed = await claimDue(free);
      } catch (err) {
        console.error("Claiming deliveries failed:", err.message);
      }
      for (const delivery of claimed) {
        const task = deliver(delivery)
          // The lease runs out and the delivery is tried again.
          .catch((err) => console.error(`Delivery ${delivery.id} result was not saved:`, err.message))
          .finally(() => {
            inFlight.delete(task);
            wake();
          });
        inFlight.add(task);
      }
      if (!stopped) await pause();
    }
  })();

  // Stops claiming, then waits for sends that already started.
  return async () => {
    stopped = true;
    wake();
    await loop;
    await Promise.all(inFlight);
  };
};

module.exports = { claimDue, deliver, runOnce, startDeliveryWorker, AUTO_DISABLE_AFTER, PER_ENDPOINT };
