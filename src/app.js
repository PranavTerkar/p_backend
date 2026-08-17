const express = require("express");
const cors = require("cors");
const userRoutes = require("./routes/userRoutes");
const authRoutes = require("./routes/authRoutes");
const organizationRoutes = require("./routes/organizationRoutes");
const apiKeyRoutes = require("./routes/apiKeyRoutes");
const eventRoutes = require("./routes/eventRoutes");


const app = express();
app.use(cors());
app.use(express.json());


app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);

// Customer-facing API (API-key authenticated) — see docs/api.md
app.use("/v1/organizations", organizationRoutes);
app.use("/v1/api-keys", apiKeyRoutes);
app.use("/v1/events", eventRoutes);

module.exports = app;