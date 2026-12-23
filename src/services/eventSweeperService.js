const { pool } = require("../configs/db");
const eventSchema = require("../models/eventSchema");
const kafkaProducer = require("./kafkaProducerService");

const INTERVAL_MS = Number(process.env.EVENT_SWEEP_INTERVAL_MS || 10000);
// Leaves time for the original request to finish its own publish first.
const GRACE_SECONDS = Number(process.env.EVENT_SWEEP_GRACE_SECONDS || 30);
const BATCH_SIZE = 100;

// Publishes events that are saved but never reached Kafka (published_at IS
// NULL), oldest first. Rows are locked with SKIP LOCKED so several API
// instances can run this without picking up the same events. A crash after a
// publish but before the commit re-publishes those events, which is the
// duplicate risk already accepted in docs/decisions.md ADR-005.
const sweepOnce = async ({ graceSeconds = GRACE_SECONDS } = {}) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const events = await eventSchema.lockUnpublished(client, { graceSeconds, limit: BATCH_SIZE });

    const publishedIds = [];
    for (const event of events) {
      try {
        await kafkaProducer.publishEvent(event);
      } catch (err) {
        // Kafka is most likely still down. Stop here to keep the order, and
        // try again on the next sweep.
        console.error("Event sweep stopped, will retry:", err.message);
        break;
      }
      publishedIds.push(event.id);
    }

    if (publishedIds.length > 0) {
      await eventSchema.markManyPublished(client, publishedIds);
    }
    await client.query("COMMIT");
    return publishedIds.length;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

// Each sweep is scheduled only after the previous one ends, so they never overlap.
const startEventSweeper = () => {
  let timer;
  let stopped = false;

  const run = async () => {
    try {
      const count = await sweepOnce();
      if (count > 0) console.log(`Event sweep published ${count} pending event(s)`);
    } catch (err) {
      console.error("Event sweep failed:", err.message);
    }
    if (!stopped) timer = setTimeout(run, INTERVAL_MS);
  };

  timer = setTimeout(run, INTERVAL_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
};

module.exports = { sweepOnce, startEventSweeper };
