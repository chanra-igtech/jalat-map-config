#!/usr/bin/env bash
# Checks the monitoring configuration with the same image versions as deploy/stack.yml:
# Prometheus config, alert rules and their unit tests, Alertmanager config, Grafana dashboards JSON.
set -Eeuo pipefail
cd "$(dirname "$0")"
PROMETHEUS_IMAGE="$(grep -o 'prom/prometheus:[^ "]*' ../stack.yml | head -1)"
ALERTMANAGER_IMAGE="$(grep -o 'prom/alertmanager:[^ "]*' ../stack.yml | head -1)"

docker run --rm -v "$PWD/prometheus:/p:ro" --entrypoint promtool "$PROMETHEUS_IMAGE" check rules /p/alerts.yml
docker run --rm -v "$PWD/prometheus:/p:ro" -w /p --entrypoint promtool "$PROMETHEUS_IMAGE" test rules alerts.test.yml
# check config resolves rule_files from the config's own path: copy both into one directory
docker run --rm -v "$PWD/prometheus:/p:ro" --entrypoint sh "$PROMETHEUS_IMAGE" -c \
  'mkdir -p /tmp/etc/prometheus && cp /p/* /tmp/etc/prometheus/ && sed "s#/etc/prometheus/#/tmp/etc/prometheus/#" /p/prometheus.yml > /tmp/etc/prometheus/prometheus.yml && promtool check config --syntax-only /tmp/etc/prometheus/prometheus.yml'
docker run --rm -v "$PWD/alertmanager:/a:ro" --entrypoint sh "$ALERTMANAGER_IMAGE" -c \
  'mkdir -p /run/secrets 2>/dev/null; sed -e "s#__TELEGRAM_CHAT_ID__#-100123#" -e "s#__TELEGRAM_API_URL__#https://api.telegram.org#" -e "s#/run/secrets/alert_telegram_bot_token#/tmp/token#" /a/alertmanager.yml > /tmp/am.yml && echo x > /tmp/token && sed -i "s|/etc/alertmanager/|/a/|" /tmp/am.yml && amtool check-config /tmp/am.yml'
for f in grafana/dashboards/*.json; do python3 -m json.tool "$f" >/dev/null && echo "dashboard ok: $f"; done
echo "monitoring config: all checks passed"
