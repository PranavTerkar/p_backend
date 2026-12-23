const express = require("express");
const router = express.Router();
const apiKeyController = require("../controllers/apiKeyController");
const auth = require("../middlewares/authMiddleware");

router.post("/", auth, apiKeyController.createApiKey);
router.get("/", auth, apiKeyController.listApiKeys);
router.delete("/:id", auth, apiKeyController.revokeApiKey);

module.exports = router;
