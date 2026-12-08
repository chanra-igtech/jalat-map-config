# Application database: PostgreSQL 18 + PostGIS 3. Built on the official multi-arch postgres
# image because postgis/postgis publishes amd64 only.
FROM postgres:18-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-18-postgis-3 \
 && rm -rf /var/lib/apt/lists/*
COPY services/app-db/initdb/ /docker-entrypoint-initdb.d/
