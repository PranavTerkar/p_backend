const Redis = require("ioredis");
require("dotenv").config();

const redis = new Redis(process.env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  retryStrategy: (times) => Math.min(times * 200, 2000),
  lazyConnect: true,
});

redis.on("error", (err) => {
  console.error("Redis error:", err.message);
});

const connectRedis = async () => {
  await redis.connect();
  console.log("Redis connected");
};

module.exports = connectRedis;
module.exports.redis = redis;
