# routing-service: Valhalla serving the graph that the pipeline built for the active dataset.
# The graph (tiles.tar + admins.sqlite) comes from /map-data/<region>/active/valhalla at runtime.
# VALHALLA_VERSION must match pipeline/Dockerfile: graph tiles are version-specific.
ARG VALHALLA_VERSION=3.9.3
FROM ghcr.io/valhalla/valhalla:${VALHALLA_VERSION}
RUN useradd --system --create-home --home-dir /var/lib/valhalla --shell /usr/sbin/nologin valhalla
COPY entrypoint.sh /usr/local/bin/routing-entrypoint
RUN chmod 0755 /usr/local/bin/routing-entrypoint
USER valhalla
WORKDIR /var/lib/valhalla
ENV REGION=cambodia
EXPOSE 8002
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8002/status >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/routing-entrypoint"]
