const { Kafka } = require("kafkajs");
require("dotenv").config();

const kafka = new Kafka({
  clientId: process.env.KAFKA_CLIENT_ID || "devflow-api",
  brokers: (process.env.KAFKA_BROKERS || "127.0.0.1:9092").split(","),
  retry: { retries: 2 },
});

const producer = kafka.producer();
let connected = false;

const connectProducer = async () => {
  await producer.connect();
  connected = true;
  console.log("Kafka producer connected");
};

const disconnectProducer = async () => {
  if (!connected) return;
  await producer.disconnect();
  connected = false;
};

module.exports = connectProducer;
module.exports.producer = producer;
module.exports.disconnectProducer = disconnectProducer;
module.exports.EVENTS_TOPIC = process.env.KAFKA_EVENTS_TOPIC || "devflow.events.v1";
