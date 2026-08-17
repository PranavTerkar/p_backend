const eventService = require("../services/eventService");

const createEvent = async (req, res) => {
  const { type, payload, source, metadata } = req.body;

  try {
    const event = await eventService.ingestEvent({
      organizationId: req.organizationId,
      type,
      payload,
      source,
      metadata,
      idempotencyKey: req.idempotencyKey,
    });

    res.status(202).json({
      id: event.id,
      type: event.type,
      status: "accepted",
      createdAt: event.created_at,
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

module.exports = { createEvent };
