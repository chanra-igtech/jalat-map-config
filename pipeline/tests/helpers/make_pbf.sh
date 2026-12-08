#!/usr/bin/env bash
# make_pbf.sh <out.osm.pbf> <replication-timestamp|none> [variant] [bounds]
# Builds a tiny PBF (5 nodes, 3 ways) in central Phnom Penh with a replication
# timestamp in its header. A different variant gives different content (and md5).
set -euo pipefail
out="$1"; ts="$2"; variant="${3:-a}"; bounds="${4:-11.56,104.91,11.58,104.93}"
IFS=, read -r minlat minlon maxlat maxlon <<<"$bounds"
xml="$(mktemp --suffix=.osm)"
cat > "$xml" <<EOF
<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6" generator="test">
  <bounds minlat="$minlat" minlon="$minlon" maxlat="$maxlat" maxlon="$maxlon"/>
  <node id="1" version="1" lat="11.5762" lon="104.9230"><tag k="name" v="Wat Phnom"/><tag k="name:km" v="វត្តភ្នំ"/></node>
  <node id="2" version="1" lat="11.5695" lon="104.9210"/>
  <node id="3" version="1" lat="11.5650" lon="104.9180"/>
  <node id="4" version="1" lat="11.5700" lon="104.9150"/>
  <node id="5" version="1" lat="11.5720" lon="104.9250"/>
  <way id="10" version="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="primary"/><tag k="variant" v="$variant"/></way>
  <way id="11" version="1"><nd ref="2"/><nd ref="3"/><tag k="highway" v="residential"/></way>
  <way id="12" version="1"><nd ref="4"/><nd ref="5"/><tag k="highway" v="tertiary"/></way>
</osm>
EOF
args=(--overwrite -o "$out" -f pbf)
[[ "$ts" != none ]] && args+=(--output-header="osmosis_replication_timestamp=$ts")
osmium cat "$xml" "${args[@]}"
rm -f "$xml"
