#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if ! docker info >/dev/null 2>&1; then
  docker desktop start
fi
if [ ! -s .env ]; then
  password=$(openssl rand -hex 20)
  (umask 077; printf 'POSTGRES_PASSWORD=%s\n' "$password" > .env)
fi
docker compose up -d --build --wait
docker compose ps
