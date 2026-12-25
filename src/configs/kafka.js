const { Kafka } = require("kafkajs");
require("dotenv").config();

const kafka = new Kafka({
  clientId: process.env.KAFKA_CLIENT_ID || "devflow-api",
  brokers: (process.env.KAFKA_BROKERS || "127.0.0.1:9092").split(","),
  retry: { retries: 2 },
});

const EVENTS_TOPIC = process.env.KAFKA_EVENTS_TOPIC || "devflow.events.v1";
const PARTITIONS = Number(process.env.KAFKA_EVENTS_PARTITIONS || 12);

// A new broker has no topics, and not every broker creates them on first use.
// Does nothing if the topic exists.
const ensureTopic = async () => {
  const admin = kafka.admin();
  try {
    await admin.connect();
    await admin.createTopics({ topics: [{ topic: EVENTS_TOPIC, numPartitions: PARTITIONS }] });
  } catch (err) {
    // On a managed broker we may not be allowed to; then it must exist already.
    console.error("Could not create the Kafka topic:", err.message);
  } finally {
    await admin.disconnect().catch(() => {});
  }
};

const producer = kafka.producer();
let connected = false;
let connecting = null;

producer.on(producer.events.DISCONNECT, () => {
  connected = false;
});

// Safe to call before every publish: does nothing when connected, and callers
// that arrive together share one attempt. KafkaJS does not reconnect by itself
// after a failed first connect, so without this a broker that was down at boot
// would stay unreachable until the API restarted.
const connectProducer = async () => {
  if (connected) return;
  if (!connecting) {
    connecting = producer
      .connect()
      .then(ensureTopic)
      .then(() => {
        connected = true;
        console.log("Kafka producer connected");
      })
      .finally(() => {
        connecting = null;
      });
  }
  await connecting;
};

const disconnectProducer = async () => {
  if (!connected) return;
  await producer.disconnect();
  connected = false;
};

module.exports = connectProducer;
module.exports.kafka = kafka;
module.exports.producer = producer;
module.exports.disconnectProducer = disconnectProducer;
module.exports.ensureTopic = ensureTopic;
module.exports.EVENTS_TOPIC = EVENTS_TOPIC;
