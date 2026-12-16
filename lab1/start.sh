#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker info >/dev/null 2>&1 || docker desktop start
./scripts/setup.sh
docker compose config -q
docker compose build api
docker compose up -d --no-build --wait --wait-timeout 120
# Reload upstream addresses even if only the API containers changed.
docker compose exec -T web nginx -t
docker compose exec -T web nginx -s reload
docker compose ps --format 'table {{.Name}}\t{{.Image}}\t{{.Status}}'
openssl x509 -in .local/keys/site.crt -noout -ext subjectAltName
