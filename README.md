# DevFlow backend

[![CI](https://github.com/PranavTerkar/p_backend/actions/workflows/ci.yml/badge.svg)](https://github.com/PranavTerkar/p_backend/actions/workflows/ci.yml)

DevFlow delivers webhooks reliably. Your app sends it an event once, and DevFlow
delivers it to every subscribed endpoint: signed, retried when an endpoint is
down, and with a record of every attempt.

This is the API and the delivery worker. The dashboard is in
[p_ui](https://github.com/PranavTerkar/p_ui).

![An event in the dashboard, delivered to one endpoint at once and to another on the second attempt](docs/images/deliveries.jpg)

## How it works

```mermaid
flowchart LR
  app[Your app] -->|"POST /v1/events"| api[API]
  dash[Dashboard] --> api
  api -->|"1. save"| pg[(PostgreSQL)]
  api -->|"2. publish"| kafka[[Kafka]]
  api -.->|"rate limits"| redis[(Redis)]
  subgraph worker[Worker]
    consumer[Consumer]
    sender[Sender]
  end
  kafka -->|"3. event id"| consumer
  consumer -->|"4. one delivery per endpoint"| pg
  pg -->|"5. claim due deliveries"| sender
  sender -->|"6. signed POST, retried"| hook[Customer endpoint]
```

1. The API saves the event in PostgreSQL before answering `202`, so an accepted
   event is never lost, even if Kafka is down.
2. The worker creates one delivery for each subscribed endpoint.
3. It sends each delivery with an HMAC signature. Failures are retried after 5
   seconds, 30 seconds, 5 minutes and 30 minutes.
4. After five failed attempts the delivery is marked dead. After five dead
   deliveries in a row the endpoint is disabled. Any event can be sent again from
   the dashboard.

Delivery is at least once: an endpoint can receive the same event twice, and
recognises it by `X-DevFlow-Event-ID`.

## What happens when something breaks

| Failure | Result |
|---|---|
| A worker is killed while sending | Another attempt starts after a 60-second lease, and the lost one is recorded as unknown |
| Kafka is down | Events are still accepted, and published when it is back |
| PostgreSQL restarts | The API and the worker reconnect by themselves |
| Redis is down | Requests that need a rate limit get `503`. Nothing already accepted is lost |
| One endpoint is slow | It gets at most 3 sends at a time, so others aren't held up |
| An endpoint's address starts pointing at a private network | The send is refused, because the address is checked on every attempt |

The slow endpoint case, measured with 2 workers and 50,000 deliveries waiting:
without the limit, a healthy endpoint received none of its 20 events in 9
seconds. With it, all 20 arrived in 0.4 seconds.

## Built with

Node.js 22, Express 5, PostgreSQL 16, Kafka (Redpanda), Redis and Docker Compose.
Tested with `node --test` against a real PostgreSQL.

## Run it

Copy `.env.example` to `.env` and set `JWT_SECRET` and `ENDPOINT_SECRET_KEY`.
Generate each with `openssl rand -hex 32`.

### Everything in Docker

```bash
docker compose up -d --build
```

This starts the API on http://localhost:3000, the delivery worker, Postgres,
Redis and Kafka (Redpanda), and runs the migrations. `GET /health` answers `200`
once the API can reach its database.

If a port is taken, set `DB_PORT`, `REDIS_PORT` or `KAFKA_PORT` in `.env`.

To send webhooks to a server on your own machine, set
`ALLOW_INSECURE_ENDPOINTS=true` and use `http://host.docker.internal:<port>` as
the endpoint's address. Never set this on a public server.

### Code on your machine

```bash
docker compose up -d db redis redpanda
npm install
npm run migrate:up
npm run dev
```

Run `npm run dev:worker` in a second terminal, or nothing is delivered.

## Test

The tests need only Postgres and use their own database, `devflow_test`:

```bash
docker compose up -d db
npm test
```

## On a server

On Ubuntu, with ports 80 and 443 open and a hostname pointing at the server:

```bash
git clone https://github.com/PranavTerkar/p_backend.git devflow
cd devflow
./scripts/setup-server.sh api.example.com
```

This installs Docker, creates `.env` with new random secrets, starts everything,
and puts [Caddy](https://caddyserver.com) in front of the API for HTTPS. To
update, run `git pull` and then the script again.

- Back up `.env`. Without `ENDPOINT_SECRET_KEY`, every endpoint's signing secret
  has to be rotated.
- Changing `POSTGRES_PASSWORD` later doesn't change the password of an existing
  database.
- Only Caddy is reachable from outside. Every other port is published on
  `127.0.0.1`.

## Design

- [Architecture](docs/architecture.md): what each part is responsible for
- [Decisions](docs/decisions.md): the alternatives, and why SQS was dropped
- [Failure modes](docs/failure-modes.md): retries, crashes and duplicates
- [API](docs/api.md): routes, webhook signature and rate limits
- [Database](docs/database.md): schema and indexes
