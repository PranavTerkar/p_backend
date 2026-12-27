const { pool } = require("../configs/db");

// One delivery per active endpoint subscribed to the event's type. Endpoints
// only get events created after they were, so a new endpoint isn't flooded with
// old ones when Kafka or the worker catches up.
const createForEvent = async (eventId) => {
  const { rowCount } = await pool.query(
    `INSERT INTO deliveries (event_id, endpoint_id, next_attempt_at)
     SELECT ev.id, e.id, now()
     FROM events ev
     JOIN endpoints e ON e.organization_id = ev.organization_id
     JOIN endpoint_event_types t ON t.endpoint_id = e.id AND t.event_type = ev.type
     WHERE ev.id = $1 AND e.status = 'ACTIVE' AND e.deleted_at IS NULL AND e.created_at <= ev.created_at
     ON CONFLICT (event_id, endpoint_id) WHERE NOT is_replay DO NOTHING`,
    [eventId]
  );
  return rowCount;
};

// Replays go to the endpoints that are active now: either every subscribed one,
// or the single endpoint asked for.
const createReplays = async ({ eventId, endpointId }, client) => {
  const { rows } = await client.query(
    `INSERT INTO deliveries (event_id, endpoint_id, next_attempt_at, is_replay)
     SELECT ev.id, e.id, now(), true
     FROM events ev
     JOIN endpoints e ON e.organization_id = ev.organization_id
     WHERE ev.id = $1 AND e.status = 'ACTIVE' AND e.deleted_at IS NULL
       AND CASE WHEN $2::uuid IS NULL
                THEN EXISTS (SELECT 1 FROM endpoint_event_types t WHERE t.endpoint_id = e.id AND t.event_type = ev.type)
                ELSE e.id = $2 END
     RETURNING id`,
    [eventId, endpointId ?? null]
  );
  return rows.map((row) => row.id);
};

// Any fixed number works, as long as nothing else in this database uses it.
const CLAIM_LOCK = 7301;

// Due deliveries, oldest first, but never more than `perEndpoint` being sent to
// one endpoint at a time, counting all workers. PROCESSING rows are due only when
// their lease ran out, which means the worker that held them died.
const lockDue = async ({ limit, perEndpoint }, client) => {
  // Workers claim in turns. Otherwise two could count the same free places and
  // both fill them. Held only while claiming, never while sending.
  await client.query("SELECT pg_advisory_xact_lock($1)", [CLAIM_LOCK]);
  const { rows } = await client.query(
    `SELECT d.id, d.status, d.attempt_count, d.endpoint_id, e.organization_id, e.url,
            (e.status = 'ACTIVE' AND e.deleted_at IS NULL) AS endpoint_active,
            ev.id AS event_id, ev.type AS event_type, ev.payload, ev.created_at AS event_created_at
     FROM endpoints e
     CROSS JOIN LATERAL (
       SELECT id FROM deliveries
       WHERE endpoint_id = e.id AND status IN ('PENDING', 'RETRYING', 'PROCESSING') AND next_attempt_at <= now()
       ORDER BY next_attempt_at
       -- Deliveries to an inactive endpoint are only cancelled, so need no cap.
       LIMIT CASE WHEN e.status = 'ACTIVE' AND e.deleted_at IS NULL THEN greatest(0, $2::int - (
         SELECT count(*) FROM deliveries busy
         WHERE busy.endpoint_id = e.id AND busy.status = 'PROCESSING' AND busy.next_attempt_at > now()
       )) ELSE $1::int END
     ) due
     JOIN deliveries d ON d.id = due.id
     JOIN events ev ON ev.id = d.event_id
     WHERE d.status IN ('PENDING', 'RETRYING', 'PROCESSING') AND d.next_attempt_at <= now()
     ORDER BY d.next_attempt_at
     LIMIT $1
     FOR UPDATE OF d SKIP LOCKED`,
    [limit, perEndpoint]
  );
  return rows;
};

const startAttempt = async ({ id, attempt, leaseSeconds }, client) => {
  await client.query(
    `UPDATE deliveries
     SET status = 'PROCESSING', attempt_count = $2, updated_at = now(),
         next_attempt_at = now() + make_interval(secs => $3)
     WHERE id = $1`,
    [id, attempt, leaseSeconds]
  );
  await client.query(
    `INSERT INTO delivery_attempts (delivery_id, attempt_number, status, started_at)
     VALUES ($1, $2, 'PROCESSING', clock_timestamp())`,
    [id, attempt]
  );
};

const closeAbandonedAttempt = async (id, client) => {
  await client.query(
    `UPDATE delivery_attempts
     SET status = 'UNKNOWN', completed_at = now(),
         error = 'The worker stopped before recording a result, so this may have been delivered'
     WHERE delivery_id = $1 AND completed_at IS NULL`,
    [id]
  );
};

// Only the worker that still holds this attempt may write its result. If the
// lease ran out and another worker took over, this changes nothing.
const finishAttempt = async ({ id, attempt, status, delaySeconds }, client) => {
  const { rowCount } = await client.query(
    `UPDATE deliveries
     SET status = $3::varchar, updated_at = now(),
         next_attempt_at = now() + make_interval(secs => $4),
         completed_at = CASE WHEN $3::varchar = 'RETRYING' THEN NULL ELSE clock_timestamp() END
     WHERE id = $1 AND attempt_count = $2 AND status = 'PROCESSING'`,
    [id, attempt, status, delaySeconds ?? null]
  );
  return rowCount > 0;
};

const recordAttempt = async ({ id, attempt, httpStatus, error, durationMs, succeeded }, client) => {
  await client.query(
    `UPDATE delivery_attempts
     SET status = $3, http_status = $4, error = $5, duration_ms = $6, completed_at = clock_timestamp()
     WHERE delivery_id = $1 AND attempt_number = $2`,
    [id, attempt, succeeded ? "SUCCESS" : "FAILED", httpStatus ?? null, error ?? null, durationMs]
  );
};

const close = async (id, status, client) => {
  await client.query(
    `UPDATE deliveries
     SET status = $2, next_attempt_at = NULL, updated_at = now(), completed_at = clock_timestamp()
     WHERE id = $1`,
    [id, status]
  );
};

const COLUMNS = `
  d.id, d.event_id, d.endpoint_id, d.status, d.attempt_count, d.is_replay, d.created_at, d.completed_at,
  CASE WHEN d.status IN ('PENDING', 'RETRYING') THEN d.next_attempt_at END AS next_attempt_at,
  e.name AS endpoint_name, e.url AS endpoint_url, ev.type AS event_type
`;
const TABLES = `
  deliveries d
  JOIN endpoints e ON e.id = d.endpoint_id
  JOIN events ev ON ev.id = d.event_id
`;
const LIST_LIMIT = 50;

const list = async ({ organizationId, eventId, endpointId }) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM ${TABLES}
     WHERE e.organization_id = $1
       AND ($2::uuid IS NULL OR d.event_id = $2)
       AND ($3::uuid IS NULL OR d.endpoint_id = $3)
     ORDER BY d.created_at DESC, d.id
     LIMIT ${LIST_LIMIT}`,
    [organizationId, eventId ?? null, endpointId ?? null]
  );
  return rows;
};

const findForMember = async ({ id, userId }) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM ${TABLES}
     JOIN organization_members m ON m.organization_id = e.organization_id AND m.user_id = $2
     WHERE d.id = $1`,
    [id, userId]
  );
  return rows[0];
};

const listAttempts = async (deliveryIds) => {
  const { rows } = await pool.query(
    `SELECT delivery_id, attempt_number, status, http_status, error, duration_ms, started_at, completed_at
     FROM delivery_attempts WHERE delivery_id = ANY($1::uuid[]) ORDER BY attempt_number`,
    [deliveryIds]
  );
  return rows;
};

module.exports = {
  createForEvent,
  createReplays,
  lockDue,
  startAttempt,
  closeAbandonedAttempt,
  finishAttempt,
  recordAttempt,
  close,
  list,
  findForMember,
  listAttempts,
};
