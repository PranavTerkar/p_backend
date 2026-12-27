const express = require("express");
const cors = require("cors");
const { pool } = require("./configs/db");
const authRoutes = require("./routes/authRoutes");
const organizationRoutes = require("./routes/organizationRoutes");
const apiKeyRoutes = require("./routes/apiKeyRoutes");
const eventRoutes = require("./routes/eventRoutes");
const endpointRoutes = require("./routes/endpointRoutes");
const deliveryRoutes = require("./routes/deliveryRoutes");


const app = express();
// How many proxies are in front of the API. Without this, every visitor behind a
// proxy shares one address, and so one login limit. Too high a number would let
// callers make up their address.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 0));
app.use(cors());
app.use(express.json());


// For Docker and load balancers. Only Postgres counts: the API is built to keep
// running while Redis or Kafka is down.
app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "database unavailable" });
  }
});

app.use("/api/auth", authRoutes);

// Customer-facing API (API-key authenticated) — see docs/api.md
app.use("/v1/organizations", organizationRoutes);
app.use("/v1/api-keys", apiKeyRoutes);
app.use("/v1/events", eventRoutes);
app.use("/v1/endpoints", endpointRoutes);
app.use("/v1/deliveries", deliveryRoutes);

module.exports = app;