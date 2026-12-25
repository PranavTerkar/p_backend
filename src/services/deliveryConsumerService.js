const { kafka, ensureTopic, EVENTS_TOPIC } = require("../configs/kafka");
const deliverySchema = require("../models/deliverySchema");
const isUuid = require("../utils/isUuid");

const GROUP_ID = process.env.KAFKA_DELIVERY_GROUP || "devflow-delivery";
const RECONNECT_MS = 5000;

// Only the id is read from the message; the event itself comes from Postgres.
// If this throws, the offset isn't committed and Kafka hands the event over
// again, which is safe because fan-out can be repeated.
const handleMessage = async (value) => {
  let id;
  try {
    id = JSON.parse(value).id;
  } catch {
    // Handled below.
  }
  if (!isUuid(id)) {
    // Retrying could never help, and would block everything behind it.
    console.error("Skipped a Kafka message without a valid event id");
    return 0;
  }
  return deliverySchema.createForEvent(id);
};

const startDeliveryConsumer = () => {
  const consumer = kafka.consumer({ groupId: GROUP_ID });
  let stopped = false;
  let timer;

  // KafkaJS reconnects by itself once running, but not if the first connect fails.
  const start = async () => {
    try {
      await consumer.connect();
      await ensureTopic();
      await consumer.subscribe({ topics: [EVENTS_TOPIC], fromBeginning: true });
      await consumer.run({ eachMessage: async ({ message }) => handleMessage(message.value?.toString()) });
      console.log("Delivery consumer running");
    } catch (err) {
      console.error("Delivery consumer could not start, will retry:", err.message);
      if (!stopped) timer = setTimeout(start, RECONNECT_MS);
    }
  };
  start();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await consumer.disconnect();
  };
};

module.exports = { handleMessage, startDeliveryConsumer };
