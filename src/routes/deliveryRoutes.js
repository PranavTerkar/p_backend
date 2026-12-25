const express = require("express");
const router = express.Router();
const deliveryController = require("../controllers/deliveryController");
const auth = require("../middlewares/authMiddleware");

router.use(auth);
router.get("/", deliveryController.listDeliveries);
router.get("/:id", deliveryController.getDelivery);

module.exports = router;
