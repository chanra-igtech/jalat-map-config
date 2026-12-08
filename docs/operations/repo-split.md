# Splitting the API and the web app into their own repositories

This repository, **Jalat-Map-Service**, stays as the platform. `api/` moves to **Jalat-Map-API** and `frontend/` to **Jalat-Map-Web**. Each repository builds and deploys its own image to the same Swarm node:

| Repository | Images | Deploys with |
|---|---|---|
| Jalat-Map-Service (platform) | map-edge, map-tiles, map-routing, map-optimization, map-app-db, map-pipeline | `deploy.sh --set platform=<sha>` |
| Jalat-Map-API | map-api (gateway and admin) | `deploy.sh --set api=<sha>` |
| Jalat-Map-Web | map-web | `deploy.sh --set web=<sha>` |

The platform owns the node: `deploy/stack.yml`, `/etc/jalat-map/stack.env`, the secrets, monitoring, backups and the pipeline. The other two repositories only choose their own image version.

## Step 1: platform changes (done, in this repository)

- **Per-component versions.** `stack.yml` uses `PLATFORM_TAG`, `API_TAG` and `WEB_TAG`. `deploy.sh` keeps them in `/etc/jalat-map/versions.env` and only changes the ones given with `--set` ([production.md](production.md#versions-on-the-node)).
- **The web app is its own service.** `frontend/Dockerfile` builds `map-web`, a small nginx serving the built app. The edge proxies `/` to it and keeps `/config.json`, `/styles`, `/fonts`, `/tiles` and `/api`. So URLs don't change, and the web image is the same in every environment.
- **Health.** `/healthz/web` on the edge (private networks only) is probed by Prometheus, like tiles, routing and the API.
- **CI.** Until the split, the platform workflow also builds `map-api` and `map-web` and sets all three versions.
- **Templates.** Ready-made workflows for the new repositories are in `deploy/repo-split/`.

Roll this out to the dev server and then production **before** splitting: deploy from `development`, then check `deploy.sh --show`, the web app and the API.

## Step 2: create the two repositories

**Done locally (2026-12-09).** `Jalat-Map-API` and `Jalat-Map-Web` sit next to this repository. Each was made with `git subtree split` (`--prefix=api` and `--prefix=frontend`), so it keeps its folder's history. Each has its workflows from `deploy/repo-split/`, a README and `master`/`development` branches. Their images build, and both end-to-end suites pass against the local stack.

To publish them, create three empty repositories under `Jalat-Parcel-Delivery` on GitHub (no README or licence), then push:

```bash
cd Jalat-Map-Service && git remote add origin git@github.com:Jalat-Parcel-Delivery/Jalat-Map-Service.git && git push -u origin development
cd ../Jalat-Map-API  && git remote add origin git@github.com:Jalat-Parcel-Delivery/Jalat-Map-API.git && git push -u origin development
cd ../Jalat-Map-Web  && git remote add origin git@github.com:Jalat-Parcel-Delivery/Jalat-Map-Web.git && git push -u origin development
```

Push only `development` at first: a push to `master` deploys to production. Push `master` once dev works and the production node is ready (step 4). Before the first push of each repository:

1. Add the same repository secrets as the platform: `DEV_REGISTRY`, `DEV_SWR_ORG_NAME`, `DEV_REGION`, `DEV_ACCESS_KEY_ID`, `DEV_SWR_LOGIN_KEY`, `DEV_HOSTNAME`, `DEV_USERNAME`, `DEV_HUAWEI_PRIVATE_KEY`, and the `PROD_*` versions.
2. Create the `development` and `production` GitHub environments. Protect `production` with required reviewers, as in the platform.
3. Push the platform first, and let its dev deploy finish (that rolls out step 1). Then push the API and web repositories.

The ssh user only needs to run `/opt/jalat-map/deploy/scripts/deploy.sh` and `docker login`. A dedicated `deploy` user in the `docker` group, with read access to `/etc/jalat-map`, is better than root.

## Step 3: remove the folders from the platform

After both new repositories have deployed to dev at least once:

1. In `.github/workflows/build-and-deploy.yml`, remove:
   - the `map-api` and `map-web` matrix entries
   - the "API lint and unit tests" step
   - `--set api=... --set web=...` in the deploy step
2. Delete `api/` and `frontend/`.
3. For local work, clone the three repositories side by side and point compose at the other two in `deploy/.env`:

   ```bash
   API_SRC=../../Jalat-Map-API
   WEB_SRC=../../Jalat-Map-Web
   ```

   Or skip building them: set `REGISTRY`, `API_TAG` and `WEB_TAG` to images in SWR and run `docker compose up -d --no-build`.

## Step 4: dev, then production

For each repository, push to `development` and check on the dev node:

```bash
sudo /opt/jalat-map/deploy/scripts/deploy.sh --show
```

Then check the app and the API:

- The web app loads at the public URL, including search and routing.
- API end-to-end tests pass. They need the admin service, which has no public port, so run them from a developer machine against the local compose stack (`yarn test:e2e` in Jalat-Map-API).

Then merge to `master` in the same order: platform, then API, then web.

## Working across the three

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
- **One deploy at a time.** `deploy.sh` holds a lock on the node, so deploys from the three repositories queue up instead of overlapping.
