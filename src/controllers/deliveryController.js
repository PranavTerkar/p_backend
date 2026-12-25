const deliveryService = require("../services/deliveryService");
const isUuid = require("../utils/isUuid");

const toResponse = (d) => ({
  id: d.id,
  eventId: d.event_id,
  eventType: d.event_type,
  endpointId: d.endpoint_id,
  endpointName: d.endpoint_name,
  endpointUrl: d.endpoint_url,
  status: d.status,
  isReplay: d.is_replay,
  attemptCount: d.attempt_count,
  nextAttemptAt: d.next_attempt_at,
  createdAt: d.created_at,
  completedAt: d.completed_at,
  attempts: d.attempts.map((a) => ({
    number: a.attempt_number,
    status: a.status,
    httpStatus: a.http_status,
    error: a.error,
    durationMs: a.duration_ms,
    startedAt: a.started_at,
    completedAt: a.completed_at,
  })),
});

const handle = (action) => async (req, res) => {
  try {
    await action(req, res);
  } catch (err) {
    if (!err.status) console.error("Delivery request failed:", err);
    res.status(err.status || 500).json({ message: err.status ? err.message : "Something went wrong" });
  }
};

// Each named value must be a UUID. Those listed in `optional` may be left out.
const requireUuids = (values, optional = []) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined && optional.includes(name)) continue;
    if (!isUuid(value)) throw Object.assign(new Error(`A valid ${name} is required`), { status: 400 });
  }
};

const listDeliveries = handle(async (req, res) => {
  const { organizationId, eventId, endpointId } = req.query;
  requireUuids({ organizationId, eventId, endpointId }, ["eventId", "endpointId"]);
  const deliveries = await deliveryService.listDeliveries({ organizationId, eventId, endpointId, userId: req.user.id });
  res.json(deliveries.map(toResponse));
});

const getDelivery = handle(async (req, res) => {
  requireUuids({ id: req.params.id });
  res.json(toResponse(await deliveryService.getDelivery({ id: req.params.id, userId: req.user.id })));
});

const replayEvent = handle(async (req, res) => {
  const eventId = req.params.id;
  const endpointId = req.body?.endpointId;
  requireUuids({ eventId, endpointId }, ["endpointId"]);
  res.status(202).json({ deliveryIds: await deliveryService.replayEvent({ eventId, endpointId, userId: req.user.id }) });
});

const sendTest = handle(async (req, res) => {
  res.status(202).json({ deliveryId: await deliveryService.sendTest({ endpointId: req.params.id, userId: req.user.id }) });
});

module.exports = { listDeliveries, getDelivery, replayEvent, sendTest };
