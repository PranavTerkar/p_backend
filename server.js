const app = require("./src/app")
const connectDb = require("./src/configs/db")
const connectRedis = require("./src/configs/redis")
const connectKafkaProducer = require("./src/configs/kafka")
const secretBox = require("./src/utils/secretBox")
const { startEventSweeper } = require("./src/services/eventSweeperService")

const PORT = process.env.PORT || 3000;

const startServer = async () => {

    await connectDb();

    // Redis and Kafka are allowed to be down at boot — request-time code
    // (rate limiting, idempotency, event ingestion) already handles both
    // being unavailable safely. Only Postgres is a hard startup dependency.
    try {
        await connectRedis();
    } catch (err) {
        console.error("Redis unavailable at startup, will keep retrying in the background:", err.message);
    }

    try {
        await connectKafkaProducer();
    } catch (err) {
        console.error("Kafka unavailable at startup, events will be saved and published once it recovers:", err.message);
    }

    if (!secretBox.isConfigured()) {
        console.error("ENDPOINT_SECRET_KEY is missing or invalid: webhook endpoints can't be created. Generate one with: openssl rand -hex 32");
    }

    startEventSweeper();

    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
}

startServer();