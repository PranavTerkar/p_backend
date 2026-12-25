const express = require("express");
const router = express.Router();
const eventController = require("../controllers/eventController");
const apiKeyAuth = require("../middlewares/apiKeyMiddleware");
const rateLimit = require("../middlewares/rateLimitMiddleware");
const validateEvent = require("../validators/eventValidator");
const auth = require("../middlewares/authMiddleware");
const deliveryController = require("../controllers/deliveryController");

router.post("/", apiKeyAuth, rateLimit, validateEvent, eventController.createEvent);
router.get("/", auth, eventController.listEvents);
router.post("/:id/replay", auth, deliveryController.replayEvent);

module.exports = router;
