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

const listEvents = async (req, res) => {
  const { organizationId } = req.query;
  if (!organizationId) {
    return res.status(400).json({ message: "organizationId is required" });
  }

  try {
    const events = await eventService.listEvents({ organizationId, requestingUserId: req.user.id });
    res.json(
      events.map((event) => ({
        id: event.id,
        type: event.type,
        payload: event.payload,
        source: event.source,
        metadata: event.metadata,
        idempotencyKey: event.idempotency_key,
        status: event.published_at ? "published" : "pending",
        createdAt: event.created_at,
        publishedAt: event.published_at,
      }))
    );
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

module.exports = { createEvent, listEvents };
