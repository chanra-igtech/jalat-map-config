#!/usr/bin/env bash
# prune.sh <region>
#
# Retention:
#   - keep the newest KEEP_VERSIONS published versions, plus the active version and
#     the version before it (the rollback target), even if they are older
#   - delete abandoned staging dirs (*.tmp) older than 1 day
#   - keep the newest KEEP_SOURCES PBF snapshots plus any PBF a kept version was built from.
#     Move older PBFs to backups/ (deleted from there after 2×KEEP_SOURCES).
source "$(dirname "$0")/lib.sh"
STEP=prune

region="${1:-}"
load_region "$region"

active="$(active_version)"
protect=()
[[ -n "$active" ]] && protect+=("$active")
[[ -n "$active" ]] && { prev="$(version_before "$active")"; [[ -n "$prev" ]] && protect+=("$prev"); }

mapfile -t versions < <(list_versions)
keep=("${protect[@]}")
for ((i = ${#versions[@]} - 1, n = 0; i >= 0 && n < KEEP_VERSIONS; i--, n++)); do
  keep+=("${versions[i]}")
done

is_kept() { local v; for v in "${keep[@]}"; do [[ "$v" == "$1" ]] && return 0; done; return 1; }

for v in "${versions[@]}"; do
  if ! is_kept "$v"; then
    log "removing dataset $v"
    rm -rf "${DATASETS_DIR:?}/$v"
    record_history prune "$v"
  fi
done

find "$DATASETS_DIR" -maxdepth 1 -name '*.tmp' -type d -mmin +1440 -print0 |
  while IFS= read -r -d '' d; do log "removing stale staging dir $(basename "$d")"; rm -rf "$d"; done

# Source snapshots: protect the ones referenced by kept manifests and the latest one.
declare -A needed=()
for v in "${keep[@]}"; do
  f="$DATASETS_DIR/$v/manifest.json"
  [[ -f "$f" ]] && needed["$(jq -r '.source.pbf' "$f")"]=1
done
[[ -L "$LATEST_PBF" ]] && needed["$(readlink "$LATEST_PBF")"]=1

mapfile -t sources < <(cd "$SOURCE_DIR" && ls -1 "$REGION"-*.osm.pbf 2>/dev/null | grep -v -- '-latest\.osm\.pbf$' | sort -r)
for ((i = 0; i < ${#sources[@]}; i++)); do
  s="${sources[i]}"
  if (( i >= KEEP_SOURCES )) && [[ -z "${needed[$s]:-}" ]]; then
    log "archiving source $s to backups/"
    mv -f "$SOURCE_DIR/$s" "$BACKUPS_DIR/"
    for ext in md5 bbox; do
      [[ -f "$SOURCE_DIR/$s.$ext" ]] && mv -f "$SOURCE_DIR/$s.$ext" "$BACKUPS_DIR/"
    done
  fi
done

mapfile -t archived < <(cd "$BACKUPS_DIR" && ls -1 "$REGION"-*.osm.pbf 2>/dev/null | sort -r)
for ((i = KEEP_SOURCES * 2; i < ${#archived[@]}; i++)); do
  log "deleting archived source ${archived[i]}"
  rm -f "$BACKUPS_DIR/${archived[i]}" "$BACKUPS_DIR/${archived[i]}".{md5,bbox}
done
log "kept versions: $(printf "%s\n" "${keep[@]}" | sort -uV | tr "\n" " ")"
