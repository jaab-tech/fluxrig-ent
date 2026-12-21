#!/usr/bin/env bash
# Runs Studio's end-to-end tests against real binaries, with no Mixer set
# up by hand.
#
#   scripts/studio-e2e.sh
#
# Each set of tests needs its own scenario active, so each set gets a Mixer and
# Racks of its own, started by scripts/studio-preview.sh in a directory made
# for the run, with a token made for the run. The sets run one after the other
# on the same ports. A set that fails keeps its directory, with the logs of the
# Mixer and the Racks; a set that passes removes it.
#
# A test that skips fails the run: here every set has the scenario its tests
# need, so a skip means a test no longer finds what it expects.
#
# Everything comes from the environment, set by `make studio-e2e`:
#   FLUXRIG_ABS            the engine checkout to build against
#   STUDIO_E2E_API_PORT   the Mixer API and Studio port
#   STUDIO_E2E_NATS_PORT  the bus port
#   STUDIO_E2E_TIMEOUT    seconds to wait for each step of a preview
#   STUDIO_E2E_SPECS_DIR  the specs filed in the store of each Mixer
#   STUDIO_E2E_FOLLOWER_API_PORT
#                          the API port of the second Mixer of the follower set
#   STUDIO_E2E_SETS       optional: the names of the sets to run, separated by spaces
#   PW_CHANNEL             optional: a browser channel, such as "chrome"
set -euo pipefail

: "${STUDIO_E2E_FOLLOWER_API_PORT:?}" "${FLUXRIG_ABS:?}" "${STUDIO_E2E_API_PORT:?}" "${STUDIO_E2E_NATS_PORT:?}" "${STUDIO_E2E_TIMEOUT:?}" "${STUDIO_E2E_SPECS_DIR:?}"
command -v jq >/dev/null || { echo "studio-e2e: jq is needed" >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"

# The sets, separated by semicolons: a name, the scenario its tests need, the
# tests, as a pattern of their titles, and the Mixer the browser uses. The
# two-region set runs every test the other sets do not. The follower set runs the
# same tests through a second Mixer that does not hold the write lease, so every
# write of Studio is forwarded to the Mixer that holds it.
ONLY_LOAD='starts a run of a test case|shows the rates of a gear while a run goes on'
ONLY_TRAFFIC='watches the traffic'
# Every set ends with the check that each write of its Studio is in the trail.
TRAIL='finds every write of Studio in the trail'
sets=(
  "two-region;$FLUXRIG_ABS/examples/scenarios/payment_switch_two_regions.yaml;--grep-invert;$ONLY_LOAD|$ONLY_TRAFFIC;holder"
  "load;$root/test/robot/suites/simulator/scenario_load_run.yaml;--grep;$ONLY_LOAD|$TRAIL;holder"
  "traffic;$root/studio/e2e/fixtures/traffic_scenario.yaml;--grep;$ONLY_TRAFFIC|$TRAIL;holder"
  "follower;$FLUXRIG_ABS/examples/scenarios/payment_switch_two_regions.yaml;--grep-invert;$ONLY_LOAD|$ONLY_TRAFFIC;follower"
)

current=""
# cleanup stops the Mixer and the Racks of the current set and waits for them
# to exit: a Mixer writes its store as it stops, and the next set needs the
# ports.
cleanup() {
  [ -n "$current" ] || return 0
  local pids=() f pid end
  for f in "$current"/*.pid; do [ -e "$f" ] && pids+=("$(cat "$f")"); done
  PREVIEW_DIR="$current" PREVIEW_API_PORT="$STUDIO_E2E_API_PORT" PREVIEW_NATS_PORT="$STUDIO_E2E_NATS_PORT" \
    PREVIEW_TIMEOUT="$STUDIO_E2E_TIMEOUT" "$root/scripts/studio-preview.sh" stop >/dev/null 2>&1 || true
  end=$((SECONDS + STUDIO_E2E_TIMEOUT))
  for pid in "${pids[@]}"; do
    while kill -0 "$pid" 2>/dev/null; do
      if [ "$SECONDS" -ge "$end" ]; then
        echo "studio-e2e: process $pid did not stop within ${STUDIO_E2E_TIMEOUT}s" >&2
        return 1
      fi
      sleep 0.2
    done
  done
  current=""
}
trap cleanup EXIT

failed=()
for entry in "${sets[@]}"; do
  IFS=';' read -r name scenario mode pattern via <<<"$entry"
  if [ -n "${STUDIO_E2E_SETS:-}" ] && ! [[ " $STUDIO_E2E_SETS " == *" $name "* ]]; then continue; fi

  dir="$(mktemp -d -t "studio-e2e-$name-XXXXXX")"
  current="$dir"
  echo "studio-e2e: set $name, scenario $(basename "$scenario"), in $dir"
  export PREVIEW_DIR="$dir" PREVIEW_API_PORT="$STUDIO_E2E_API_PORT" PREVIEW_NATS_PORT="$STUDIO_E2E_NATS_PORT" \
    PREVIEW_TIMEOUT="$STUDIO_E2E_TIMEOUT" PREVIEW_SCENARIO="$scenario" PREVIEW_SPECS_DIR="$STUDIO_E2E_SPECS_DIR" \
    PREVIEW_TOKEN_FILE="$dir/token" FLUXRIG_ABS
  url="http://localhost:$STUDIO_E2E_API_PORT"
  if [ "$via" = follower ]; then
    export PREVIEW_FOLLOWER_API_PORT="$STUDIO_E2E_FOLLOWER_API_PORT"
    url="http://localhost:$STUDIO_E2E_FOLLOWER_API_PORT"
  else
    unset PREVIEW_FOLLOWER_API_PORT
  fi
  if ! "$root/scripts/studio-preview.sh" start >"$dir/preview.out" 2>&1; then
    echo "studio-e2e: set $name: the preview did not start; see $dir/preview.out and $dir/logs" >&2
    failed+=("$name")
    cleanup
    continue
  fi

  rc=0
  (cd "$root/studio" && FLUXRIG_STUDIO_URL="$url" FLUXRIG_API_TOKEN="$(cat "$dir/token")" \
    PLAYWRIGHT_JSON_OUTPUT_NAME="$dir/report.json" npx playwright test --reporter=list,json "$mode" "$pattern") || rc=$?
  cleanup

  ran="$(jq '.stats.expected + .stats.unexpected + .stats.flaky' "$dir/report.json" 2>/dev/null || echo 0)"
  skipped="$(jq '.stats.skipped' "$dir/report.json" 2>/dev/null || echo 0)"
  if [ "$rc" -ne 0 ] || [ "$skipped" -ne 0 ] || [ "$ran" -eq 0 ]; then
    echo "studio-e2e: set $name failed: playwright exit $rc, $ran ran, $skipped skipped; logs in $dir" >&2
    failed+=("$name")
  else
    echo "studio-e2e: set $name passed: $ran tests"
    rm -rf "$dir"
  fi
done

if [ "${#failed[@]}" -ne 0 ]; then
  echo "studio-e2e: failed sets: ${failed[*]}" >&2
  exit 1
fi
echo "studio-e2e: every set passed"
