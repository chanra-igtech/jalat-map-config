# routing-service (optimisation part): VROOM as a pure solver behind a small HTTP wrapper.
# VROOM is given cost matrices computed by Valhalla (by the gateway / routing-check), so it never
# calls a routing engine itself. vroom-express and the vroom-docker image stopped in 2023, so VROOM
# is built from a pinned release tag.

FROM ubuntu:24.04 AS build
ARG VROOM_VERSION=v1.15.0
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential pkg-config git ca-certificates libasio-dev libssl-dev libglpk-dev \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "${VROOM_VERSION}" --recurse-submodules --shallow-submodules \
      https://github.com/VROOM-Project/vroom.git /src/vroom \
    && make -C /src/vroom/src -j"$(nproc)" \
    && /src/vroom/bin/vroom --help >/dev/null

FROM ubuntu:24.04
ARG VROOM_VERSION=v1.15.0
ENV VROOM_VERSION=${VROOM_VERSION}
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libssl3t64 libglpk40 python3 curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --no-create-home --shell /usr/sbin/nologin vroom
COPY --from=build /src/vroom/bin/vroom /usr/local/bin/vroom
COPY server.py /opt/vroom/server.py
USER vroom
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/health >/dev/null || exit 1
CMD ["python3", "-I", "/opt/vroom/server.py"]
