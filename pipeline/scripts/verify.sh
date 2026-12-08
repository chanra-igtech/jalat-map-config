#!/usr/bin/env bash
# verify.sh <region> <pbf> [md5file]
#
# Integrity checks on a source PBF:
#   1. md5 matches the upstream .md5 file (if given)
#   2. size >= MIN_PBF_BYTES
#   3. osmium reads the whole file (`fileinfo -e` decodes every block)
#   4. header bbox lies inside EXPECTED_BBOX
#   5. a replication timestamp is present (used for versioning and diffs)
#   6. way count >= MIN_WAYS (catches truncated or wrong-region extracts)
# Prints a JSON summary on stdout. Exits non-zero on the first failed check.
source "$(dirname "$0")/lib.sh"
STEP=verify

region="${1:-}"; pbf="${2:-}"; md5file="${3:-}"
load_region "$region"
[[ -f "$pbf" ]] || die "file not found: $pbf"

if [[ -n "$md5file" ]]; then
  expected="$(awk '{print $1; exit}' "$md5file")"
  actual="$(file_md5 "$pbf")"
  [[ "$expected" =~ ^[0-9a-f]{32}$ ]] || die "md5 file does not contain a checksum"
  [[ "$expected" == "$actual" ]] || die "md5 mismatch: expected $expected, got $actual"
  log "md5 ok ($actual)"
fi

size="$(file_size "$pbf")"
(( size >= MIN_PBF_BYTES )) || die "file too small: $size bytes < MIN_PBF_BYTES=$MIN_PBF_BYTES"

info="$(osmium fileinfo -e -j "$pbf")" || die "osmium could not read $pbf (corrupt or truncated)"

ts="$(jq -r '.header.option.osmosis_replication_timestamp // empty' <<<"$info")"
[[ -n "$ts" ]] || die "no osmosis_replication_timestamp in PBF header"

ways="$(jq -r '.data.count.ways' <<<"$info")"
(( ways >= MIN_WAYS )) || die "only $ways ways < MIN_WAYS=$MIN_WAYS (truncated or wrong region?)"

bbox="$(pbf_bbox "$pbf")" || die "PBF has no header bounding box (and no .bbox sidecar)"
IFS=, read -r bminlon bminlat bmaxlon bmaxlat <<<"$bbox"
IFS=, read -r eminlon eminlat emaxlon emaxlat <<<"$EXPECTED_BBOX"
inside="$(awk -v a="$bminlon" -v b="$bminlat" -v c="$bmaxlon" -v d="$bmaxlat" \
               -v e="$eminlon" -v f="$eminlat" -v g="$emaxlon" -v h="$emaxlat" \
          'BEGIN { print (a>=e && b>=f && c<=g && d<=h && a<c && b<d) ? "yes" : "no" }')"
[[ "$inside" == yes ]] || die "bbox $bminlon,$bminlat,$bmaxlon,$bmaxlat is outside EXPECTED_BBOX $EXPECTED_BBOX"

log "ok: $size bytes, $ways ways, timestamp $ts, bbox $bminlon,$bminlat,$bmaxlon,$bmaxlat"
jq -n --arg ts "$ts" --argjson size "$size" --argjson info "$info" --arg bbox "$bbox" '{
  replication_timestamp: $ts,
  bytes: $size,
  bbox: ($bbox | split(",") | map(tonumber)),
  counts: $info.data.count,
  data_timestamp: $info.data.timestamp
}'
