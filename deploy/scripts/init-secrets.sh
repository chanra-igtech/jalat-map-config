#!/usr/bin/env bash
# Creates the secret files the stack needs, in SECRETS_DIR (default /etc/jalat-map/secrets),
# mode 600. Existing files are kept. Run as root on the Swarm node.
#
# usage: init-secrets.sh [--from-env deploy/.env]
#   --from-env  take APP_DB_PASSWORD, NOMINATIM_PASSWORD, API_KEY_PEPPER, ADMIN_TOKEN and
#               SWAGGER_PASSWORD from a compose .env (moving an existing installation to the
#               stack: the databases were initialised with those passwords, and API keys were
#               hashed with that pepper)
#
# alert_telegram_bot_token is never generated: put the bot token from @BotFather there.
# user_db_url starts as "none" (common places sync off); write the read-only User Service DB URL
# there to turn it on (docs/operations/api.md, "Common places").
set -Eeuo pipefail
SECRETS_DIR="${SECRETS_DIR:-/etc/jalat-map/secrets}"
from_env=""
[[ "${1:-}" == --from-env ]] && from_env="${2:?usage: $0 [--from-env FILE]}"

umask 077
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

value_from_env() { [[ -n "$from_env" ]] && sed -n "s/^$1=//p" "$from_env" | tail -n 1 || true; }
random() { head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c "$1"; }

put() { # put <file> <env name in .env or ""> <random length>
  local f="$SECRETS_DIR/$1" v=""
  if [[ -s "$f" ]]; then echo "kept      $f"; return; fi
  [[ -n "$2" ]] && v="$(value_from_env "$2")"
  if [[ -n "$v" ]]; then printf '%s' "$v" > "$f"; echo "from env  $f"
  else random "$3" > "$f"; echo "generated $f"; fi
}

put app_db_password        APP_DB_PASSWORD    32
put nominatim_password     NOMINATIM_PASSWORD 32
put api_key_pepper         API_KEY_PEPPER     48
put admin_token            ADMIN_TOKEN        48
put swagger_password       SWAGGER_PASSWORD   24
put grafana_admin_password ""                 24
if [[ -s "$SECRETS_DIR/user_db_url" ]]; then echo "kept      $SECRETS_DIR/user_db_url"
else printf none > "$SECRETS_DIR/user_db_url"; echo "none      $SECRETS_DIR/user_db_url (common places sync off)"; fi
if [[ ! -s "$SECRETS_DIR/alert_telegram_bot_token" ]]; then
  echo "missing   $SECRETS_DIR/alert_telegram_bot_token: write the Telegram bot token there (printf '%s' TOKEN > FILE)" >&2
  exit 1
fi
echo "kept      $SECRETS_DIR/alert_telegram_bot_token"
