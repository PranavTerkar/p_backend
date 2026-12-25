const endpointService = require("../services/endpointService");
const isUuid = require("../utils/isUuid");

const toResponse = (endpoint) => ({
  id: endpoint.id,
  organizationId: endpoint.organization_id,
  name: endpoint.name,
  url: endpoint.url,
  status: endpoint.status,
  eventTypes: endpoint.event_types,
  createdAt: endpoint.created_at,
  updatedAt: endpoint.updated_at,
});

const handle = (action) => async (req, res) => {
  try {
    await action(req, res);
  } catch (err) {
    // Only errors we raised on purpose have a status; anything else stays in the log.
    if (!err.status) console.error("Endpoint request failed:", err);
    res.status(err.status || 500).json({ message: err.status ? err.message : "Something went wrong" });
  }
};

const requireValidId = (req, res, next) => {
  if (!isUuid(req.params.id)) return res.status(400).json({ message: "Invalid endpoint id" });
  next();
};

const listEndpoints = handle(async (req, res) => {
  const { organizationId } = req.query;
  if (!isUuid(organizationId)) {
    return res.status(400).json({ message: "A valid organizationId is required" });
  }
  const endpoints = await endpointService.listEndpoints({ organizationId, userId: req.user.id });
  res.json(endpoints.map(toResponse));
});

const createEndpoint = handle(async (req, res) => {
  const { endpoint, secret } = await endpointService.createEndpoint({ ...req.body, userId: req.user.id });
  // The only response, besides a rotation, that ever contains the secret.
  res.status(201).json({ ...toResponse(endpoint), secret });
});

const getEndpoint = handle(async (req, res) => {
  res.json(toResponse(await endpointService.getEndpoint({ id: req.params.id, userId: req.user.id })));
});

const updateEndpoint = handle(async (req, res) => {
  const endpoint = await endpointService.updateEndpoint({
    id: req.params.id,
    userId: req.user.id,
    changes: req.body,
  });
  res.json(toResponse(endpoint));
});

const deleteEndpoint = handle(async (req, res) => {
  await endpointService.deleteEndpoint({ id: req.params.id, userId: req.user.id });
  res.status(204).end();
});

const rotateSecret = handle(async (req, res) => {
  res.json(await endpointService.rotateSecret({ id: req.params.id, userId: req.user.id }));
});

module.exports = {
  requireValidId,
  listEndpoints,
  createEndpoint,
  getEndpoint,
  updateEndpoint,
  deleteEndpoint,
  rotateSecret,
};
