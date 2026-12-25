// Turns events into deliveries and sends them. Runs apart from the API, so slow
// customer endpoints never slow down ingestion and each can be scaled alone.
const connectDb = require("./src/configs/db");
const secretBox = require("./src/utils/secretBox");
const { startDeliveryConsumer } = require("./src/services/deliveryConsumerService");
const { startDeliveryWorker } = require("./src/services/deliveryWorkerService");

const start = async () => {
  if (!secretBox.isConfigured()) {
    console.error("ENDPOINT_SECRET_KEY is missing or invalid, so webhooks can't be signed. See .env.example");
    process.exit(1);
  }
  await connectDb();
  const stopConsumer = startDeliveryConsumer();
  const stopWorker = startDeliveryWorker();
  console.log("Delivery worker running");

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log("Finishing deliveries in progress...");
    await Promise.allSettled([stopConsumer(), stopWorker()]);
    await connectDb.pool.end();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
};

start();
