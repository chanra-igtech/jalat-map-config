#!/usr/bin/env bash
# Deploys (or updates) the stack on this Swarm node, after checking the settings.
#
# usage: deploy.sh [--set <component>=<tag>]...   deploy, changing the named components' versions
#        deploy.sh --show                         print the recorded versions and the running images
#
# Components and their images (each built by its own repository's CI and pushed to REGISTRY):
#   platform  map-edge, map-tiles, map-routing, map-optimization, map-app-db, map-pipeline
#   api       map-api (gateway, admin)
#   web       map-web
#   web-admin map-web-admin (optional: while its image doesn't exist yet, it runs with 0 replicas)
#
# The versions in use are kept in VERSIONS_ENV, so a deploy of one component keeps the others where
# they are. A version is recorded only after Swarm has rolled it out; each deploy is appended to
# versions.log next to it. Rollback: deploy.sh --set api=<earlier tag>
#
# environment:
#   STACK_ENV     settings file (default /etc/jalat-map/stack.env; see deploy/stack.env.example)
#   VERSIONS_ENV  versions file (default versions.env next to STACK_ENV)
#   STACK_NAME    (default jalat-map)
#   DEPLOY_LOCK_WAIT  seconds to wait for another deploy to finish (default 900)
#   DEPLOY_IMAGE_TAG  deprecated: the same as --set for every component
set -Eeuo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
STACK_ENV="${STACK_ENV:-/etc/jalat-map/stack.env}"
VERSIONS_ENV="${VERSIONS_ENV:-$(dirname "$STACK_ENV")/versions.env}"
VERSIONS_LOG="${VERSIONS_ENV%.env}.log"
STACK_NAME="${STACK_NAME:-jalat-map}"
COMPONENTS="platform api web web-admin"
# Deployed only once their image exists (a new repository before its first CI run).
OPTIONAL_COMPONENTS="web-admin"

log() { printf '%s [deploy] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
usage() { sed -n '3,6p' "$0" | sed 's/^# \{0,1\}//'; }

# Variable holding a component's tag, and the images it covers.
tag_var() {
  case "$1" in
    platform) echo PLATFORM_TAG ;;
    api) echo API_TAG ;;
    web) echo WEB_TAG ;;
    web-admin) echo WEB_ADMIN_TAG ;;
    *) return 1 ;;
  esac
}
component_images() {
  case "$1" in
    platform) echo map-edge map-tiles map-routing map-optimization map-app-db map-pipeline ;;
    api) echo map-api ;;
    web) echo map-web ;;
    web-admin) echo map-web-admin ;;
  esac
}
component_of_image() {
  case "$1" in
    map-api) echo api ;;
    map-web) echo web ;;
    map-web-admin) echo web-admin ;;
    map-*) echo platform ;;
    *) return 1 ;;
  esac
}
versions_line() {
  local c v out=""
  for c in $COMPONENTS; do v="$(tag_var "$c")"; out+="$c=${!v} "; done
  echo "${out% }"
}

# ---- arguments --------------------------------------------------------------------------------
SETS=()
SHOW=0
while (($#)); do
  case "$1" in
    --set) [[ $# -ge 2 ]] || die "--set needs <component>=<tag>"; SETS+=("$2"); shift 2 ;;
    --set=*) SETS+=("${1#--set=}"); shift ;;
    --show) SHOW=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

# ---- settings and versions --------------------------------------------------------------------
[[ -r "$STACK_ENV" ]] || die "cannot read $STACK_ENV (copy deploy/stack.env.example)"
set -a
# shellcheck disable=SC1090
source "$STACK_ENV"
# shellcheck disable=SC1090
[[ -r "$VERSIONS_ENV" ]] && source "$VERSIONS_ENV"
set +a

if [[ -n "${DEPLOY_IMAGE_TAG:-}" ]]; then
  log "DEPLOY_IMAGE_TAG is deprecated: use --set <component>=<tag>"
  for c in $COMPONENTS; do SETS=("$c=$DEPLOY_IMAGE_TAG" ${SETS[@]+"${SETS[@]}"}); done
fi
for s in ${SETS[@]+"${SETS[@]}"}; do
  c="${s%%=*}"; t="${s#*=}"
  if [[ "$s" != *=* ]] || ! v="$(tag_var "$c")"; then
    die "--set $s: expected <component>=<tag>, component one of: $COMPONENTS"
  fi
  [[ "$t" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "--set $s: not a valid image tag"
  printf -v "$v" '%s' "$t"
done
# Not recorded yet: IMAGE_TAG from an older stack.env, else latest.
for c in $COMPONENTS; do
  v="$(tag_var "$c")"
  printf -v "$v" '%s' "${!v:-${IMAGE_TAG:-latest}}"
  export "${v?}"
done
REGISTRY="${REGISTRY:-jalat}"

if ((SHOW)); then
  echo "recorded in $VERSIONS_ENV (with --set applied): $(versions_line)"
  [[ -r "$VERSIONS_LOG" ]] && { echo; echo "last deploys ($VERSIONS_LOG):"; tail -n 10 "$VERSIONS_LOG"; }
  echo
  docker service ls --filter "label=com.docker.stack.namespace=$STACK_NAME" --format 'table {{.Name}}\t{{.Replicas}}\t{{.Image}}'
  exit 0
fi

export JALAT_MAP_HOME="${JALAT_MAP_HOME:-$(cd "$HERE/../.." && pwd)}"
export SECRETS_DIR="${SECRETS_DIR:-/etc/jalat-map/secrets}"
export MAP_DATA_DIR="${MAP_DATA_DIR:-/srv/map-data}"
export METRICS_TEXTFILE_DIR="${METRICS_TEXTFILE_DIR:-/var/lib/node_exporter/textfile}"
export REGION="${REGION:-cambodia}"
export CERTBOT_DOMAINS="${CERTBOT_DOMAINS:-${SERVER_NAME:-}}"

# ---- one deploy at a time (CI of three repositories can arrive together) -----------------------
if command -v flock >/dev/null; then
  exec 9>"$(dirname "$VERSIONS_ENV")/deploy.lock"
  flock -w "${DEPLOY_LOCK_WAIT:-900}" 9 || die "another deploy is still running"
else
  log "WARNING: flock not found, deploying without a lock"
fi

# ---- checks -----------------------------------------------------------------------------------
[[ "$(docker info --format '{{.Swarm.LocalNodeState}}')" == active ]] || die "this node is not in a swarm (docker swarm init)"
for v in PUBLIC_URL SERVER_NAME ALERT_TELEGRAM_CHAT_ID; do
  [[ -n "${!v:-}" ]] || die "$v is not set in $STACK_ENV"
done
[[ "$PUBLIC_URL" == https://* || "${TLS_MODE:-on}" == off ]] || die "PUBLIC_URL must be https:// when TLS_MODE=on"
if [[ "${TLS_MODE:-on}" == on && "${CERTBOT_REPLICAS:-1}" != 0 && -z "${CERTBOT_EMAIL:-}" ]]; then
  die "CERTBOT_EMAIL is required for Let's Encrypt (or set CERTBOT_REPLICAS=0)"
fi
# user_db_url (common places sync) is optional: "none" keeps the sync off until it is set up.
if [[ ! -e "$SECRETS_DIR/user_db_url" ]]; then
  printf none > "$SECRETS_DIR/user_db_url" && chmod 600 "$SECRETS_DIR/user_db_url" \
    || die "cannot create $SECRETS_DIR/user_db_url (run deploy/scripts/init-secrets.sh)"
  log "created $SECRETS_DIR/user_db_url = none: the common places sync is off (docs/operations/api.md)"
fi
for s in app_db_password nominatim_password api_key_pepper admin_token swagger_password grafana_admin_password alert_telegram_bot_token user_db_url; do
  [[ -s "$SECRETS_DIR/$s" ]] || die "missing secret $SECRETS_DIR/$s (deploy/scripts/init-secrets.sh)"
done
[[ -L "$MAP_DATA_DIR/$REGION/active" ]] || die "no active dataset at $MAP_DATA_DIR/$REGION/active (run the pipeline's initial-import first)"
mkdir -p "$METRICS_TEXTFILE_DIR"
for f in prometheus/prometheus.yml prometheus/alerts.yml alertmanager/alertmanager.yml blackbox/blackbox.yml; do
  [[ -f "$JALAT_MAP_HOME/deploy/monitoring/$f" ]] || die "missing $JALAT_MAP_HOME/deploy/monitoring/$f (JALAT_MAP_HOME?)"
done

# Every image must exist before Swarm is asked to run it (a typo'd tag would otherwise leave
# tasks rejected until the update monitor gives up).
image_available() { docker image inspect "$1" >/dev/null 2>&1 || docker manifest inspect "$1" >/dev/null 2>&1; }
for c in $COMPONENTS; do
  v="$(tag_var "$c")"
  for img in $(component_images "$c"); do
    image_available "$REGISTRY/$img:${!v}" && continue
    if [[ " $OPTIONAL_COMPONENTS " == *" $c "* && " ${SETS[*]+${SETS[*]}} " != *" $c="* ]]; then
      log "WARNING: image $REGISTRY/$img:${!v} not found: $c runs with 0 replicas until its CI deploys it"
      export "$(echo "${c//-/_}" | tr '[:lower:]' '[:upper:]')_REPLICAS=0"
      continue
    fi
    die "image $REGISTRY/$img:${!v} not found (pushed? docker login ${REGISTRY%%/*}?)"
  done
done
# The pipeline runs from host cron, not as a service: have its image here before deploying.
PIPELINE_IMAGE_REF="$REGISTRY/map-pipeline:$PLATFORM_TAG"
docker image inspect "$PIPELINE_IMAGE_REF" >/dev/null 2>&1 || docker pull -q "$PIPELINE_IMAGE_REF" >/dev/null

# ---- deploy -----------------------------------------------------------------------------------
log "deploying $STACK_NAME from $REGISTRY: $(versions_line); public URL $PUBLIC_URL"
docker stack deploy --with-registry-auth --prune --detach=false \
  -c "$JALAT_MAP_HOME/deploy/stack.yml" "$STACK_NAME"

# A service whose update failed is rolled back by Swarm: then it runs the old tag, and the new
# version must not be recorded.
mismatch=0
while read -r name image; do
  [[ -n "$name" ]] || continue
  image="${image%@*}"; repo="${image%:*}"; tag="${image##*:}"
  [[ "$repo" == "$REGISTRY"/* ]] || continue
  c="$(component_of_image "${repo##*/}")" || continue
  v="$(tag_var "$c")"
  if [[ "$tag" != "${!v}" ]]; then
    log "ERROR: $name runs $tag, expected ${!v} (update failed and rolled back?)"
    mismatch=1
  fi
done < <(docker service ls --filter "label=com.docker.stack.namespace=$STACK_NAME" --format '{{.Name}} {{.Image}}')
docker stack services "$STACK_NAME" --format 'table {{.Name}}\t{{.Replicas}}\t{{.Image}}'
((mismatch == 0)) || die "deploy incomplete; versions not recorded ($VERSIONS_ENV unchanged)"

# ---- record -----------------------------------------------------------------------------------
tmp="$(mktemp "$VERSIONS_ENV.XXXXXX")"
{
  echo "# Image tags running on this node. Written by deploy/scripts/deploy.sh: change with --set."
  for c in $COMPONENTS; do v="$(tag_var "$c")"; echo "$v=${!v}"; done
} >"$tmp"
chmod 644 "$tmp"
mv "$tmp" "$VERSIONS_ENV"
changed="${SETS[*]+${SETS[*]}}"
printf '%s %s by=%s set=[%s]\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(versions_line)" "${SUDO_USER:-${USER:-?}}" "$changed" >>"$VERSIONS_LOG"
log "recorded $(versions_line) in $VERSIONS_ENV"

# The cron jobs run REGISTRY/map-pipeline:latest (PIPELINE_IMAGE): point it at this platform version.
if [[ "$PLATFORM_TAG" != latest ]]; then
  docker tag "$PIPELINE_IMAGE_REF" "$REGISTRY/map-pipeline:latest"
fi

# Secrets of earlier SECRETS_VERSIONs that no service uses any more can go.
for old in $(docker secret ls --format '{{.Name}}' | grep "^${STACK_NAME}_.*_v[0-9]*$" | grep -v "_v${SECRETS_VERSION:-1}$" || true); do
  docker secret rm "$old" >/dev/null 2>&1 && log "removed unused secret $old" || true
done
