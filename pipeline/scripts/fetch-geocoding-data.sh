#!/usr/bin/env bash
# fetch-geocoding-data: download Nominatim's Wikipedia/Wikidata importance table into
# /map-data/shared/nominatim/ (used by the initial import and by blue/green reimports).
# Search ranking without it treats a pharmacy and a province as equally important.
source "$(dirname "$(readlink -f "$0")")/lib.sh"
STEP=fetch-geocoding-data
url="${IMPORTANCE_URL:-https://nominatim.org/data/wikimedia-importance.csv.gz}"
dir="$MAP_DATA/shared/nominatim"
dest="$dir/wikimedia-importance.csv.gz"
mkdir -p "$dir"
if [[ -s "$dest" && "${1:-}" != "--force" ]]; then
  log "already present: $dest ($(file_size "$dest") bytes); use --force to refresh"
  exit 0
fi
log "downloading $url"
# nominatim.org rejects clients that don't identify themselves.
curl -fsSL --retry 3 -A "jalat-map-pipeline (self-hosted Nominatim)" -o "$dest.part" "$url"
gzip -t "$dest.part" || die "downloaded file is not valid gzip"
mv -f "$dest.part" "$dest"
sha256sum "$dest" | tee "$dest.sha256" >&2
log "done: $(file_size "$dest") bytes"
