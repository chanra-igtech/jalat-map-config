# shellcheck shell=bash
# Job outcome metrics for Prometheus, through node-exporter's textfile collector.
#
#   source lib-metrics.sh
#   job_metrics_on_exit <task> <region> <max_age_seconds>   # call once, early in the script
#
# On exit it writes $METRICS_TEXTFILE_DIR/jalat_map_job_<task>_<region>.prom with
#   jalat_map_job_last_run_timestamp_seconds, jalat_map_job_last_run_success (1/0),
#   jalat_map_job_last_success_timestamp_seconds (kept from the previous file on failure),
#   jalat_map_job_max_age_seconds (for the ScheduledJobOverdue alert).
# Without a writable METRICS_TEXTFILE_DIR it does nothing (local development).

METRICS_TEXTFILE_DIR="${METRICS_TEXTFILE_DIR:-/var/lib/node_exporter/textfile}"

job_metrics_write() {
  local task="$1" region="$2" max_age="$3" status="$4"
  [[ -d "$METRICS_TEXTFILE_DIR" && -w "$METRICS_TEXTFILE_DIR" ]] || return 0
  local file="$METRICS_TEXTFILE_DIR/jalat_map_job_${task}_${region}.prom" now last_success labels
  now="$(date +%s)"
  labels="task=\"$task\",region=\"$region\""
  if (( status == 0 )); then
    last_success="$now"
  else
    last_success="$(sed -n 's/^jalat_map_job_last_success_timestamp_seconds{[^}]*} //p' "$file" 2>/dev/null || true)"
    [[ "$last_success" =~ ^[0-9]+$ ]] || last_success=0
  fi
  cat > "$file.$$" <<METRICS
# HELP jalat_map_job_last_run_timestamp_seconds When the job last finished.
# TYPE jalat_map_job_last_run_timestamp_seconds gauge
jalat_map_job_last_run_timestamp_seconds{$labels} $now
# HELP jalat_map_job_last_run_success 1 if the last run succeeded.
# TYPE jalat_map_job_last_run_success gauge
jalat_map_job_last_run_success{$labels} $(( status == 0 ? 1 : 0 ))
# HELP jalat_map_job_last_success_timestamp_seconds When the job last succeeded (0: never).
# TYPE jalat_map_job_last_success_timestamp_seconds gauge
jalat_map_job_last_success_timestamp_seconds{$labels} $last_success
# HELP jalat_map_job_max_age_seconds Alert when the last success is older than this.
# TYPE jalat_map_job_max_age_seconds gauge
jalat_map_job_max_age_seconds{$labels} $max_age
METRICS
  mv "$file.$$" "$file"   # atomic: node-exporter never reads a half-written file
}

job_metrics_on_exit() {
  _JM_TASK="$1"; _JM_REGION="$2"; _JM_MAX_AGE="$3"
  # Keep an EXIT trap the script already set (e.g. removing a lock), and run it afterwards.
  local prev; prev="$(trap -p EXIT)"
  _JM_PREV=""
  [[ -n "$prev" ]] && { eval "set -- $prev"; _JM_PREV="$3"; }
  trap '_jm_rc=$?; job_metrics_write "$_JM_TASK" "$_JM_REGION" "$_JM_MAX_AGE" "$_jm_rc"; eval "$_JM_PREV"; exit $_jm_rc' EXIT
}
