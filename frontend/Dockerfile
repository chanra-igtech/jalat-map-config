# map-web: the Jalat Map web app, built and served by a small nginx on port 8080.
# The platform's edge (map-edge) proxies `/` here. It also serves /config.json, /styles, /tiles,
# /fonts and /api on the same origin, so this image holds only the static app.
#   docker build -t jalat/map-web .        (build context: this folder)

FROM node:22-alpine AS build
# npm 10 has a peer-resolution bug with this dependency tree; npm 11 is fine.
RUN npm install -g npm@11 >/dev/null
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . ./
# Unit tests gate the image (the Playwright e2e suite runs against a deployed stack).
RUN npm test && npm run build

FROM nginxinc/nginx-unprivileged:1.30-alpine
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
