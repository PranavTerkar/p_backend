# DevFlow backend

[![CI](https://github.com/PranavTerkar/p_backend/actions/workflows/ci.yml/badge.svg)](https://github.com/PranavTerkar/p_backend/actions/workflows/ci.yml)

Accepts events over HTTP and delivers them to webhook endpoints, signed and with
retries. The dashboard is in [p_ui](https://github.com/PranavTerkar/p_ui).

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

[Architecture](docs/architecture.md) ·
[Decisions](docs/decisions.md) ·
[Failure modes](docs/failure-modes.md) ·
[API](docs/api.md) ·
[Database](docs/database.md)
