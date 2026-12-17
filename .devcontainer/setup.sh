#!/usr/bin/env bash
set -euo pipefail
if [ ! -f .env.local ]; then
  cp .env.example .env.local
  sed -i "s/replace-with-at-least-32-random-characters/$(openssl rand -hex 32)/" .env.local
  if [[ -n "${CODESPACE_NAME:-}" && -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]]; then
    printf '\nBETTER_AUTH_URL=https://%s-3000.%s\n' "$CODESPACE_NAME" "$GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN" >> .env.local
  fi
fi
docker compose up -d --wait db
npm ci
npm run db:migrate
npm run db:seed:demo
