#!/bin/sh
# TLS_MODE=on: put a certificate at /tmp/tls/{fullchain,privkey}.pem before nginx starts, and
# keep it current afterwards.
#   - The certbot service copies the Let's Encrypt certificate into TLS_CERT_DIR (a shared
#     volume, readable by this unprivileged nginx). That one is used when present.
#   - Until the first certificate is issued, a temporary self-signed one is generated, so nginx
#     can start and answer the ACME challenge on port 8080.
#   - A background loop checks TLS_CERT_DIR every TLS_CHECK_INTERVAL seconds and reloads nginx
#     when the certificate changes (first issue, then each renewal).
set -eu
[ "${TLS_MODE:-off}" = on ] || exit 0

SRC="${TLS_CERT_DIR:-/etc/nginx/certs}"
DST=/tmp/tls
mkdir -p "$DST"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [tls] $*" >&2; }
sum() { [ -s "$SRC/fullchain.pem" ] && [ -s "$SRC/privkey.pem" ] && cat "$SRC/fullchain.pem" "$SRC/privkey.pem" | md5sum | cut -d' ' -f1 || echo none; }

install_from_src() {
  cp "$SRC/fullchain.pem" "$DST/fullchain.pem.new" && cp "$SRC/privkey.pem" "$DST/privkey.pem.new" \
    && mv "$DST/privkey.pem.new" "$DST/privkey.pem" && mv "$DST/fullchain.pem.new" "$DST/fullchain.pem"
}

current="$(sum)"
if [ "$current" != none ]; then
  install_from_src
  log "using the certificate from $SRC"
else
  days="${SELF_SIGNED_DAYS:-30}"
  openssl req -x509 -newkey rsa:2048 -nodes -days "$days" -subj "/CN=${SERVER_NAME:-localhost}" \
    -keyout "$DST/privkey.pem" -out "$DST/fullchain.pem" 2>/dev/null
  log "no certificate in $SRC yet: serving a self-signed one (valid $days days) until certbot issues one"
fi

(
  while sleep "${TLS_CHECK_INTERVAL:-60}"; do
    next="$(sum)"
    [ "$next" = "$current" ] || [ "$next" = none ] && continue
    if install_from_src && nginx -t -q 2>/dev/null && nginx -s reload; then
      log "certificate changed: reloaded nginx"
      current="$next"
    else
      log "certificate changed but nginx rejected it; keeping the previous one, retrying"
    fi
  done
) &
