const express = require("express");
const router = express.Router();
const eventController = require("../controllers/eventController");
const apiKeyAuth = require("../middlewares/apiKeyMiddleware");
const rateLimit = require("../middlewares/rateLimitMiddleware");
const validateEvent = require("../validators/eventValidator");

router.post("/", apiKeyAuth, rateLimit, validateEvent, eventController.createEvent);

module.exports = router;
