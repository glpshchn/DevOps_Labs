#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local/keys reports/evidence
if [ ! -f .env ]; then
  (umask 077; echo "POSTGRES_PASSWORD=$(openssl rand -hex 20)" >.env)
fi
if [ ! -s .local/keys/site.crt ] || ! openssl x509 -checkend 3600 -noout -in .local/keys/site.crt >/dev/null; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 90 -subj '/CN=board.test' \
    -addext 'subjectAltName=DNS:board.test,DNS:info.test' -keyout .local/keys/site.key -out .local/keys/site.crt
fi
if [ ! -s .local/keys/htpasswd ]; then
  (umask 077; openssl rand -hex 12 >.local/password)
  printf 'admin:%s\n' "$(openssl passwd -apr1 -stdin <.local/password)" >.local/keys/htpasswd
fi
chmod 644 .local/keys/htpasswd
