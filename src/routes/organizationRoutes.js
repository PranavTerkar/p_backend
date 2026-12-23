const express = require("express");
const router = express.Router();
const organizationController = require("../controllers/organizationController");
const auth = require("../middlewares/authMiddleware");

router.post("/", auth, organizationController.createOrganization);
router.get("/", auth, organizationController.listOrganizations);

module.exports = router;
