# DevFlow — Event Lifecycle

## Event model

An event represents something the customer wants DevFlow to deliver.

```json
{
  "id": "evt_123",
  "type": "payment.completed",
  "tenantId": "org_123",
  "timestamp": "2026-08-10T12:00:00Z",
  "data": {
    "paymentId": "pay_123",
    "amount": 4999
  }
}
```

Properties:

- globally unique event ID
- tenant ownership (`organization_id`)
- event type
- creation timestamp
- payload
- **immutable after creation** — events are never modified once ingested;
  correcting bad data means sending a new event, not patching the old one

## Delivery model

One event can create multiple deliveries — one per matching endpoint.

```text
event_123
    |
    +---- endpoint_A
    |
    +---- endpoint_B
    |
    +---- endpoint_C
```

**Event ≠ Delivery.** An event represents *what happened*. A delivery
represents *DevFlow attempting to send that event to one endpoint*. This
split is what lets each endpoint retry, fail, and reach DLQ independently
without affecting the others or the underlying event. See
[decisions.md](decisions.md) (ADR-006) for the reasoning.

## Delivery state machine

```text
PENDING
   |
   v
QUEUED
   |
   v
PROCESSING
   |
   +--------------------+
   |                    |
   v                    v
SUCCESS               FAILED
                        |
                        v
                     RETRYING
                        |
                +-------+-------+
                |               |
                v               v
             SUCCESS          FAILED
                                 |
                                 v
                                DLQ
```

Terminal states: `SUCCESS`, `DLQ`, `CANCELLED`.

State meanings:

| State | Meaning |
|---|---|
| `PENDING` | Delivery record created, not yet queued to SQS |
| `QUEUED` | Message submitted to SQS, awaiting a worker |
| `PROCESSING` | A worker has picked up the message and is sending the HTTP request |
| `SUCCESS` | Endpoint returned a 2xx; terminal |
| `FAILED` | Attempt failed; about to be evaluated for retry or DLQ |
| `RETRYING` | Scheduled for a future attempt per the retry policy |
| `DLQ` | Retry limit exhausted; terminal until customer replay |
| `CANCELLED` | Delivery cancelled before completion (e.g. endpoint deleted); terminal |

A replay creates a **new delivery** in `PENDING`, rather than resetting a
DLQ'd one — this preserves the original attempt history intact (see below)
and gives the customer a clean new timeline to inspect.

## Delivery attempts

A delivery can have multiple attempts, and **attempt history is never
overwritten** — each attempt is an immutable record.

```text
Delivery: del_123

Attempt 1 -> HTTP 500 -> 143ms
Attempt 2 -> HTTP 502 -> 201ms
Attempt 3 -> HTTP 200 -> 182ms
```

This gives us debugging, auditability, latency analysis, retry analysis,
and customer-facing visibility — all from one append-only table
(`delivery_attempts`, see [database.md](database.md)).

## End-to-end lifecycle

```text
1. Customer sends event
           |
           v
2. API authenticates request
           |
           v
3. Rate limit check
           |
           v
4. Idempotency check
           |
           v
5. Validate event
           |
           v
6. Persist event
           |
           v
7. Publish event to Kafka
           |
           v
8. Return 202
           |
           v
9. Delivery consumer receives event
           |
           v
10. Find matching endpoints
           |
           v
11. Create delivery records
           |
           v
12. Submit delivery jobs to SQS
           |
           v
13. Worker consumes job
           |
           v
14. Generate signature
           |
           v
15. Send HTTP request
           |
       +---+---+
       |       |
      2xx    failure
       |       |
       v       v
   SUCCESS   RETRY
                 |
                 v
             SQS again
                 |
                 v
              Worker
                 |
            ... retries ...
                 |
                 v
                DLQ
```

Steps 1–8 happen synchronously inside the request/response cycle; the
customer's client only waits for step 8. Steps 9 onward happen
asynchronously and can be arbitrarily slower without affecting the
customer's application. See [failure-modes.md](failure-modes.md) for retry
timing and [failure-modes.md](failure-modes.md) for what happens when any
step in this chain fails partway through.
