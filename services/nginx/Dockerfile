# Map edge: nginx serving the generated styles, fonts and /config.json, proxying /tiles to
# Martin with a shared cache, /api to the gateway and / to the web app (map-web, its own
# image and repository). Build context: repository root.
#   docker build -f services/nginx/Dockerfile -t jalat/map-edge .

# --- build: styles ---
FROM node:22-alpine AS build
# npm 10 has a peer-resolution bug with this dependency tree; npm 11 is fine.
RUN npm install -g npm@11 >/dev/null
WORKDIR /src/services/styles
COPY services/styles/package.json services/styles/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY services/styles/ ./
COPY services/tiles/martin.yaml /src/services/tiles/martin.yaml
RUN npm test && node build-styles.mjs /out/styles

# --- Khmer font files for the styles' `font-faces` (MapLibre GL JS ≥ 6.7 shapes with them) ---
FROM alpine:3.22 AS fonts
RUN apk add --no-cache curl
COPY services/fonts/ /tmp/fonts/
RUN /tmp/fonts/fetch-fonts.sh /out/fonts Khmer

# --- runtime ---
FROM nginxinc/nginx-unprivileged:1.30-alpine
ENV SERVER_NAME=_ \
    MARTIN_UPSTREAM=martin:3000 \
    TILE_CACHE_MAX_SIZE=5g \
    TILE_RATE_LIMIT=50r/s \
    TILE_RATE_BURST=200 \
    CORS_ALLOW_ORIGIN=* \
    HEALTH_TILE_PATH=cambodia/0/0/0 \
    GATEWAY_UPSTREAM=gateway:3000 \
    WEB_UPSTREAM=web:8080 \
    WEB_ADMIN_UPSTREAM=web-admin:8080 \
    ADMIN_UPSTREAM=admin:3001 \
    API_RATE_LIMIT=20r/s \
    API_RATE_BURST=40 \
    DEMO_API_KEY= \
    TLS_MODE=off \
    HSTS_HEADER="max-age=31536000" \
    GRAFANA_UPSTREAM=grafana:3000 \
    OPS_ALLOW=all
COPY services/nginx/nginx.conf /etc/nginx/nginx.conf
COPY services/nginx/templates/ /etc/nginx/templates/
COPY --from=build /out/styles /usr/share/nginx/styles
COPY --from=fonts /out/fonts /usr/share/nginx/fonts
COPY services/nginx/40-tls.sh /docker-entrypoint.d/40-tls.sh
USER root
RUN apk add --no-cache openssl \
 && rm -f /etc/nginx/conf.d/default.conf && mkdir -p /var/cache/nginx/tiles /var/www/acme /etc/nginx/certs \
 && chown -R nginx:nginx /var/cache/nginx /etc/nginx/conf.d
USER nginx
EXPOSE 8080 8443
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
