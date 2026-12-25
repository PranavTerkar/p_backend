#!/usr/bin/env bash
# Sets up DevFlow on an Ubuntu server, or updates it. Safe to run again: it never
# changes an existing .env.
#
#   ./scripts/setup-server.sh <hostname>
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  domain="${1:?Usage: ./scripts/setup-server.sh <hostname>}"
  # Generated first, so that a failure stops the script instead of leaving a blank.
  db_password=$(openssl rand -hex 24)
  jwt_secret=$(openssl rand -hex 32)
  endpoint_key=$(openssl rand -hex 32)
  (umask 077 && cat > .env) <<EOF
COMPOSE_FILE=docker-compose.yml:docker-compose.server.yml
DOMAIN=$domain
POSTGRES_PASSWORD=$db_password
JWT_SECRET=$jwt_secret
ENDPOINT_SECRET_KEY=$endpoint_key
EOF
  echo "Created .env. Back it up: ENDPOINT_SECRET_KEY can't be recovered."
fi

if ! docker compose version >/dev/null 2>&1; then
  sudo apt-get update -q
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -yq docker.io docker-compose-v2
  sudo systemctl enable --now docker
fi

sudo docker compose up -d --build --wait --wait-timeout 180 app worker caddy
sudo docker compose ps
