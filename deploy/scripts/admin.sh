#!/usr/bin/env bash
# Calls the internal admin service (API keys, datasets, pipeline history) from the Swarm node.
# The admin service has no published port: this runs curl in a throwaway container on the
# stack's internal network, with the token from the secrets directory.
#
# usage: admin.sh <METHOD> <path under /admin/v1> [json body]
#   admin.sh GET /api-keys
#   admin.sh POST /api-keys '{"name":"order-service","scopes":["geocoding","routing","optimization"]}'
#   admin.sh PATCH /api-keys/<id> '{"rateLimitPerMinute":1000}'
#   admin.sh DELETE /api-keys/<id>
#   admin.sh GET /datasets
#   admin.sh GET '/pipeline/history?limit=20'
set -Eeuo pipefail
SECRETS_DIR="${SECRETS_DIR:-/etc/jalat-map/secrets}"
STACK_NAME="${STACK_NAME:-jalat-map}"
CURL_IMAGE="${CURL_IMAGE:-curlimages/curl:8.23.0}"

method="${1:?usage: $0 <METHOD> <path> [json body]}"
path="${2:?usage: $0 <METHOD> <path> [json body]}"
body="${3:-}"

# The token goes to curl as a header file, never on a command line (visible in `ps`).
headers="$(mktemp)"
trap 'rm -f "$headers"' EXIT
chmod 600 "$headers"
printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$(cat "$SECRETS_DIR/admin_token")" > "$headers"

args=(-sS -X "$method" -H @/run/headers "http://admin:3001/admin/v1$path")
[[ -n "$body" ]] && args+=(--data-binary "$body")
docker run --rm -u "$(id -u):$(id -g)" --network "${STACK_NAME}_internal" -v "$headers:/run/headers:ro" "$CURL_IMAGE" "${args[@]}"
echo
