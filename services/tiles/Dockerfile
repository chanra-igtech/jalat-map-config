# vector-tile-server: Martin with Noto fonts (Latin + Khmer) and the style sprites.
# The MBTiles come from the /map-data volume at runtime; no geographic data is baked in.

# --- assets: fonts (services/fonts/fonts.lock) and sprite icons, pinned by commit/checksum ---
# Build context: repository root.
FROM alpine:3.22 AS assets
RUN apk add --no-cache curl tar
ARG BRIGHT_COMMIT=65c699326edce05da9bbda2c53116314259f1503
ARG POSITRON_COMMIT=5f4d3457396c8dd9879a41d11edfb318877e1ddc
COPY services/fonts/ /tmp/fonts/
RUN /tmp/fonts/fetch-fonts.sh /assets/fonts
# Sprite icons: Martin builds the sprite sheets from these SVG folders on the fly.
WORKDIR /assets/sprites
RUN set -eu; \
    curl -fsSL "https://github.com/openmaptiles/osm-bright-gl-style/archive/${BRIGHT_COMMIT}.tar.gz" \
      | tar xz --strip-components=1 --wildcards '*/icons/*.svg' && mv icons osm-bright; \
    curl -fsSL "https://github.com/openmaptiles/positron-gl-style/archive/${POSITRON_COMMIT}.tar.gz" \
      | tar xz --strip-components=1 --wildcards '*/icons/*.svg' && mv icons positron; \
    test "$(ls osm-bright | wc -l)" -gt 90 && test "$(ls positron | wc -l)" -ge 1

# --- runtime ---
FROM ghcr.io/maplibre/martin:2.1.0
COPY --from=assets /assets/fonts /srv/martin/fonts
COPY --from=assets /assets/sprites /srv/martin/sprites
COPY services/tiles/martin.yaml /srv/martin/martin.yaml
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD ["/usr/local/bin/martin", "health"]
CMD ["--config", "/srv/martin/martin.yaml"]
