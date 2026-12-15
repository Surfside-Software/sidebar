#!/usr/bin/env bash
# Use only this locally built image and a unique disposable volume.
set -euo pipefail
export SIDEBAR_IMAGE="$1"
export SIDEBAR_ORIGIN=https://sidebar.example.invalid SIDEBAR_PORT=0
export SIDEBAR_OWNER=owner@example.invalid SIDEBAR_FROM=login@example.invalid
export SIDEBAR_MAIL_URL=http://127.0.0.1:9999/mail SIDEBAR_MAIL_TOKEN=synthetic
SIDEBAR_SECRET=$(openssl rand -hex 32)
export SIDEBAR_SECRET
project=sidebar-test-$(openssl rand -hex 8)
compose() {
  docker compose --env-file /dev/null -p "$project" -f compose.yaml -f compose.image.yaml "$@"
}
trap 'compose down --volumes' EXIT
check() {
  local address
  address=$(compose port sidebar 8787)
  [[ "$address" == 127.0.0.1:* ]]
  curl --noproxy '*' -fsS "http://$address/healthz"
  curl --noproxy '*' -fsS -H 'Host: sidebar.example.invalid' "http://$address/mark.svg" | cmp public/mark.svg -
  for pair in '/api/workspace 404' '/pilot/workspace 401'; do
    read -r path code <<< "$pair"
    test "$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' -H 'Host: sidebar.example.invalid' "http://$address$path")" = "$code"
  done
}
compose up -d --no-build --pull never --wait --wait-timeout 90
check
compose stop
compose up -d --no-build --pull never --wait --wait-timeout 90
check
