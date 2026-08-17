const express = require("express");
const router = express.Router();
const apiKeyController = require("../controllers/apiKeyController");
const auth = require("../middlewares/authMiddleware");

router.post("/", auth, apiKeyController.createApiKey);

module.exports = router;
