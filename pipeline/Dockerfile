# map-pipeline: osm-data-import + openmaptiles-generator
# Contains no geographic data. Everything lives in the /map-data volume.
# Planetiler 0.11+ requires Java 25.
FROM eclipse-temurin:25-jre-noble AS runtime

ARG PLANETILER_VERSION=0.11.2
ARG PLANETILER_SHA256=ef972d7ce4688c182fe05399dbebc877cb23ea38467f91454f61c9d95fb32248
ARG PYOSMIUM_VERSION=4.3.2
# Valhalla build tools + Python bindings (offline routing for validation). Must match the
# routing service image (services/routing/Dockerfile): graph tiles are version-specific.
ARG VALHALLA_VERSION=3.9.3

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      osmium-tool python3 python3-venv sqlite3 jq curl ca-certificates util-linux postgresql-client \
 && rm -rf /var/lib/apt/lists/*

# pyosmium from PyPI: Ubuntu's python3-pyosmium lacks the pyosmium-up-to-date tool used
# for incremental source updates.
RUN python3 -m venv /opt/pyosmium \
 && /opt/pyosmium/bin/pip install --no-cache-dir "osmium==${PYOSMIUM_VERSION}" "pyvalhalla==${VALHALLA_VERSION}" \
 && ln -s /opt/pyosmium/bin/pyosmium-up-to-date /usr/local/bin/pyosmium-up-to-date \
 && for t in valhalla_build_config valhalla_build_admins valhalla_build_tiles valhalla_build_extract; do \
      ln -s "/opt/pyosmium/bin/$t" "/usr/local/bin/$t"; done
# Scripts that need the Valhalla bindings run with this interpreter.
ENV VALHALLA_PYTHON=/opt/pyosmium/bin/python3

RUN mkdir -p /opt/planetiler \
 && curl -fsSL -o /opt/planetiler/planetiler.jar \
      "https://github.com/onthegomap/planetiler/releases/download/v${PLANETILER_VERSION}/planetiler.jar" \
 && echo "${PLANETILER_SHA256}  /opt/planetiler/planetiler.jar" | sha256sum -c - \
 && echo "version=${PLANETILER_VERSION}" > /opt/planetiler/planetiler.version

COPY scripts/ /opt/pipeline/scripts/
COPY regions/ /opt/pipeline/regions/
COPY sql/ /opt/pipeline/sql/
RUN chmod +x /opt/pipeline/scripts/*.sh /opt/pipeline/scripts/map-pipeline /opt/pipeline/scripts/*.py

ENV PIPELINE_HOME=/opt/pipeline \
    MAP_DATA=/map-data \
    PLANETILER_JAR=/opt/planetiler/planetiler.jar \
    TZ=UTC
WORKDIR /map-data
ENTRYPOINT ["/opt/pipeline/scripts/map-pipeline"]

# Test image: `docker build --target test -t jalat/map-pipeline:test pipeline/`
FROM runtime AS test
RUN apt-get update && apt-get install -y --no-install-recommends bats && rm -rf /var/lib/apt/lists/*
COPY tests/ /opt/pipeline/tests/
ENTRYPOINT ["bats", "--print-output-on-failure", "/opt/pipeline/tests"]
