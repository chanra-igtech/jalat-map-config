# The four repositories

The Jalat Map platform is four git repositories, cloned side by side in `Jalat-Map-Service/`:

| Repository | Contents | Images | Deploys with |
|---|---|---|---|
| **jalat-map-config** (this one, `git@github.com:chanra-igtech/jalat-map-config.git`) | pipeline, tiles, geocoding, routing, edge, styles, Swarm stack, server settings, monitoring, backups, docs | map-edge, map-tiles, map-routing, map-optimization, map-app-db, map-pipeline | `deploy.sh --set platform=<sha>` |
| **jalat-map-api** (`git@github.com:chanra-igtech/jalat-map-api.git`) | API gateway and admin service | map-api | `deploy.sh --set api=<sha>` |
| **jalat-map-web** (`git@github.com:chanra-igtech/jalat-map-web.git`) | web app | map-web | `deploy.sh --set web=<sha>` |
| **jalat-map-web-admin** (`git@github.com:chanra-igtech/jalat-map-web-admin.git`) | admin web UI | map-web-admin | `deploy.sh --set web-admin=<sha>` |

jalat-map-config owns the server: `deploy/stack.yml`, `/etc/jalat-map/stack.env`, the secrets, monitoring, backups and the pipeline. The others only choose their own image version.

How it fits together:

- **Versions.** `stack.yml` uses `PLATFORM_TAG`, `API_TAG`, `WEB_TAG` and `WEB_ADMIN_TAG`. `deploy.sh` keeps them in `/etc/jalat-map/versions.env` and changes only the ones given with `--set` ([production.md](production.md#versions-on-the-node)).
- **Web app.** It runs as its own `web` service. The edge proxies `/` to it and keeps `/config.json`, `/styles`, `/fonts`, `/tiles` and `/api`, so URLs are the same as before the split. `/healthz/web` (private networks) is probed by Prometheus.
- **Admin web UI.** It runs as the `web-admin` service. The edge proxies `/admin/` to it and `/admin/v1/` to the admin service, both limited to `OPS_ALLOW`; operators sign in with the admin token. Until its first image is deployed, `deploy.sh` runs the service with 0 replicas instead of failing (`OPTIONAL_COMPONENTS`). It was added on 2026-12-09 as a new repository (no history to carry over).
- **Local stack.** `deploy/docker-compose.yml` builds `map-api` and `map-web` from `../../jalat-map-api` and `../../jalat-map-web`, relative to `deploy/`.
  - `API_SRC` and `WEB_SRC` in `deploy/.env` point elsewhere.
  - Or run images from SWR instead: set `REGISTRY`, `API_TAG` and `WEB_TAG`, then `docker compose up -d --no-build`.

History: `api/` and `frontend/` were split out of this repository on 2026-12-09 with `git subtree split`, so each new repository keeps its folder's history.

## Rolling out

The two new repositories' `development` branches were pushed with `[skip ci]`, so nothing has been built or deployed from them yet. In this order:

1. **Set up each GitHub repository.**
   - Add the same secrets to all of them:
     - `DEV_REGISTRY`, `DEV_SWR_ORG_NAME`, `DEV_REGION`, `DEV_ACCESS_KEY_ID`, `DEV_SWR_LOGIN_KEY`
     - `DEV_HOSTNAME`, `DEV_USERNAME`, `DEV_HUAWEI_PRIVATE_KEY`
     - the `UAT_*` and `PROD_*` versions
   - Create the `development`, `uat` and `production` environments, with required reviewers on `production`.
2. **Let jalat-map-config's dev deploy finish.** Its `development` branch was pushed on 2026-12-09. The deploy puts `deploy.sh --set`, versions.env and the web service on the dev server. If the secrets weren't there yet, re-run the Development workflow once they are.

3. **Deploy the API and the web app to dev.** Push a commit to `development` in each, or use "Run workflow" on its Development workflow.
4. **Check dev.**
   - `sudo /opt/jalat-map/deploy/scripts/deploy.sh --show` lists the versions of every component.
   - The web app loads at the public URL, including search and routing.
   - The API end-to-end tests need the admin service, which has no public port. Run them against the local stack (`yarn test:e2e` in jalat-map-api).
5. **UAT, then production.** Push `uat`, then `master`, each in the order config, API, web, web admin. Each push deploys to that environment ([production.md](production.md#uat-server)).

The ssh user only needs to run `/opt/jalat-map/deploy/scripts/deploy.sh` and `docker login`. A dedicated `deploy` user in the `docker` group, with read access to `/etc/jalat-map`, is better than root.

## Working across the repositories

- **Settings first.** A new environment variable, secret or volume for the API or the web app goes into the platform's `deploy/stack.yml` and `stack.env.example` first, and is deployed. The release that needs it comes after.
- **Contracts.**
  - The API's contract is its OpenAPI document (`/api/docs-json`).
  - The edge's contract with the web app is `/config.json` plus the routes `/styles`, `/tiles`, `/fonts` and `/api/v1`.
  - A breaking change to either needs a version, or a release in the right order.
- **Database.**
  - The API owns the `api` schema (API keys).
  - The pipeline (platform) owns the admin boundaries and the geocoding tables.
  - Neither changes the other's tables.
- **Rollback.** Each component on its own: `deploy.sh --set api=<earlier sha>`. `/etc/jalat-map/versions.log` shows what ran when.
- **One deploy at a time.** `deploy.sh` holds a lock on the node, so deploys from the repositories queue up instead of overlapping.
