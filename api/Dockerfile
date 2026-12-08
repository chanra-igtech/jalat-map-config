# map-api-gateway and map-admin-service: one image, two commands.
#   gateway: node dist/gateway/main.js   (default)
#   admin:   node dist/admin/main.js

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000
COPY tsconfig.json tsconfig.build.json jest.config.js ./
COPY src ./src
COPY test ./test
# Unit tests gate the image: no engines or database needed (recorded fixtures).
RUN yarn test --ci && yarn build

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production --network-timeout 600000 && yarn cache clean

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/health/live" >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "dist/gateway/main.js"]
