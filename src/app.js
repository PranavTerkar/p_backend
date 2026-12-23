const express = require("express");
const cors = require("cors");
const authRoutes = require("./routes/authRoutes");
const organizationRoutes = require("./routes/organizationRoutes");
const apiKeyRoutes = require("./routes/apiKeyRoutes");
const eventRoutes = require("./routes/eventRoutes");
const endpointRoutes = require("./routes/endpointRoutes");


const app = express();
app.use(cors());
app.use(express.json());


app.use("/api/auth", authRoutes);

// Customer-facing API (API-key authenticated) — see docs/api.md
app.use("/v1/organizations", organizationRoutes);
app.use("/v1/api-keys", apiKeyRoutes);
app.use("/v1/events", eventRoutes);
app.use("/v1/endpoints", endpointRoutes);

module.exports = app;