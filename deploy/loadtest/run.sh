#!/usr/bin/env bash
# Runs a k6 load test from a container on the stack's internal network, against the edge.
#
# usage: run.sh <tiles|geocoding|routing> [k6 options, e.g. -e RATE=30 -e DURATION=5m]
# environment:
#   LOADTEST_API_KEY  key with geocoding/routing/optimization scopes and a high per-key limit
#                     (admin.sh POST /api-keys '{"name":"loadtest","scopes":[...],"rateLimitPerMinute":100000}')
#   BASE_URL          default https://nginx:8443 (TLS, as clients use it)
#   STACK_NAME        default jalat-map
#
# All load comes from one address. nginx's per-IP limits (TILE_RATE_LIMIT, API_RATE_LIMIT) are
# meant for single clients, so raise them for the test (stack.env, deploy) and restore them
# afterwards. Results: docs/operations/load-testing.md.
set -Eeuo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
test="${1:?usage: $0 <tiles|geocoding|routing> [k6 options]}"; shift
[[ -f "$HERE/$test.js" ]] || { echo "no such test: $test" >&2; exit 1; }
exec docker run --rm -i --network "${STACK_NAME:-jalat-map}_internal" --memory 1g \
  -v "$HERE:/scripts:ro" -v "$HERE/../../pipeline/regions:/data:ro" \
  -e BASE_URL="${BASE_URL:-https://nginx:8443}" -e API_KEY="${LOADTEST_API_KEY:-}" \
  grafana/k6:2.4.0 run --summary-trend-stats "avg,med,p(95),p(99),max" "$@" "/scripts/$test.js"
