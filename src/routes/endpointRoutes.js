const express = require("express");
const router = express.Router();
const endpointController = require("../controllers/endpointController");
const { validateCreate, validateUpdate } = require("../validators/endpointValidator");
const auth = require("../middlewares/authMiddleware");
const deliveryController = require("../controllers/deliveryController");

const { requireValidId } = endpointController;

router.use(auth);
router.get("/", endpointController.listEndpoints);
router.post("/", validateCreate, endpointController.createEndpoint);
router.get("/:id", requireValidId, endpointController.getEndpoint);
router.patch("/:id", requireValidId, validateUpdate, endpointController.updateEndpoint);
router.delete("/:id", requireValidId, endpointController.deleteEndpoint);
router.post("/:id/rotate-secret", requireValidId, endpointController.rotateSecret);
router.post("/:id/test", requireValidId, deliveryController.sendTest);

module.exports = router;
