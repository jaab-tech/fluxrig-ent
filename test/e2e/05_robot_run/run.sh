#!/bin/bash
# Copyright (c) 2026 JAAB Tech SAS, Uruguay
# SPDX-License-Identifier: BSL-1.1
#
# A suite started with POST /robot/api/runners/<runner>/runs ends with a sealed record in
# the audit trail, also when the Mixer is down at the end of the run. A real enterprise
# Mixer and a real runner node run a suite of a small local repository: one target files
# a report and ends at once, and one holds while the Mixer is stopped.
#
# The Mixer runs the bus here, so the bus stops with it. The NATS client of the runner
# keeps what it publishes while it reconnects, and sends it when the bus is back. The
# end of the second run then reaches the restarted Mixer on the live path, or arrives
# before the Mixer follows the events and is written by the catch-up. Which one happens
# is a race, and the test says which. It checks what must hold either way: one sealed
# record, also after more catch-ups. The unit tests of pkg/robotmixer cover the
# catch-up alone.
#
# The work directory is made with mktemp -d and stays for reading after the run. Nothing
# is removed.
set -uo pipefail

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
source "${BASE_DIR}/../common/ent_e2e.sh"
trap stop_ent EXIT

RUNNER="runner-e2e"
API_PORT=9154
SNAKE_PORT=4267
ENROLL_TIMEOUT=30
# A run ends in seconds. The record needs the seal interval (1s here) on the live path,
# and the grace and the interval of the catch-up (5s and 3s here) after a restart.
RECORD_TIMEOUT=60
# Long enough to stop the Mixer while the run goes, and short enough to end before the
# Mixer is back.
HOLD_SECONDS=6
CATCHUP_GRACE=5s
CATCHUP_INTERVAL=3s

banner "Robot runs on the Mixer E2E"

require_free_ports "$API_PORT" "$SNAKE_PORT"
mkdir -p /tmp/fluxrig
WORK_DIR=$(mktemp -d /tmp/fluxrig/work_robot_run.XXXXXX) || fail "cannot make the work directory"
log_info "Workspace: ${WORK_DIR}"
mkdir -p "${WORK_DIR}/mixer/logs" "${WORK_DIR}/mixer/data" "${WORK_DIR}/rack/logs" "${WORK_DIR}/rack/data"
API_URL="http://127.0.0.1:${API_PORT}"

# The repository of the suites. The runner fetches its trunk and runs make in a worktree.
REPO="${WORK_DIR}/suites"
mkdir -p "$REPO"
cat > "${REPO}/Makefile" <<EOF
quick:
	@printf '<html><body>quick</body></html>' > \$(CURDIR)/log.html
	@echo '{"event":"file","kind":"log","path":"\$(CURDIR)/log.html"}' >> "\$\$FLUXRIG_ROBOT_EVENTS"

hold:
	@sleep ${HOLD_SECONDS}
EOF
git -C "$REPO" init -q -b main || fail "git init"
git -C "$REPO" add Makefile
git -C "$REPO" -c user.name=e2e -c user.email=e2e@localhost commit -q -m suites || fail "git commit"
COMMIT=$(git -C "$REPO" rev-parse HEAD)

cat > "${WORK_DIR}/rack/robot-catalog.yaml" <<EOF
settings:
  work_dir: ${WORK_DIR}/rack/runs
  port_offsets: [2000]
  stop_timeout: 10s
  events_poll_interval: 100ms
  ended_keep: 1h
repos:
  suites:
    url: ${REPO}
    trunk: main
    dir: ${WORK_DIR}/rack/clone
suites:
  - {name: quick, repo: suites, target: quick, class: functional}
  - {name: hold, repo: suites, target: hold, class: functional}
EOF

for c in mixer rack; do
    sed -e "s/@API_PORT@/${API_PORT}/g" -e "s/@SNAKE_PORT@/${SNAKE_PORT}/g" -e "s/@RACK_NAME@/${RUNNER}/g" \
        "${ENT_ROOT}/test/e2e/common/${c}.toml" > "${WORK_DIR}/${c}/fluxrig.toml"
done
sed -i.orig -e 's/^\[rack\]$/[rack]\nkind = "robot-runner"/' "${WORK_DIR}/rack/fluxrig.toml"
grep -q '^kind = "robot-runner"' "${WORK_DIR}/rack/fluxrig.toml" || fail "the runner configuration has no kind"
( cd "${WORK_DIR}/mixer" && "$(bin_dir)/fluxrig" record keygen --out record.key >/dev/null 2>&1 ) || fail "record key"
cat >> "${WORK_DIR}/mixer/fluxrig.toml" <<EOF

[record]
enabled = true
emit_control_plane = true
signing_key_file = "record.key"
trusted_signers_file = "record.key.pub"
seal_interval = "1s"
EOF

export FLUXRIG_ROBOT_CATCHUP_GRACE="$CATCHUP_GRACE"
export FLUXRIG_ROBOT_CATCHUP_INTERVAL="$CATCHUP_INTERVAL"
export FLUXRIG_ROBOT_CATALOG="${WORK_DIR}/rack/robot-catalog.yaml"

FAILS=0
check() {
    if [ "$1" = "$2" ]; then
        log_success "$3"
    else
        log_error "$3: got '$1', want '$2'"
        FAILS=$((FAILS + 1))
    fi
}

# Usage: start_run SUITE. Prints the run ID.
start_run() {
    local status
    status=$(curl -s -o "${WORK_DIR}/start.out" -w "%{http_code}" --max-time 10 -X POST \
        "${API_URL}/robot/api/runners/${RUNNER}/runs" -H "Content-Type: application/json" \
        -d "{\"suite\":\"$1\",\"commit\":\"${COMMIT}\"}")
    [ "$status" = "202" ] || { cat "${WORK_DIR}/start.out" >&2; fail "the start of $1 was refused (HTTP $status)"; }
    jq -r '.run.id // .id' "${WORK_DIR}/start.out"
}

# Usage: wait_record RUN. Waits for the sealed run.end record of RUN and keeps it in
# ${WORK_DIR}/record-RUN.json.
wait_record() {
    local deadline=$((SECONDS + RECORD_TIMEOUT))
    while (( SECONDS < deadline )); do
        if curl -s --max-time 5 -G "${API_URL}/api/v1/records" --data-urlencode "attr=action=robot.run.end" \
            --data-urlencode "attr=run=$1" > "${WORK_DIR}/record-$1.json" 2>/dev/null \
            && [ "$(jq '.entries | length' "${WORK_DIR}/record-$1.json" 2>/dev/null)" -ge 1 ]; then
            return 0
        fi
        sleep 1
    done
    return 1
}

start_ent_mixer
start_ent_rack_alone
wait_for_rack "${API_URL}/api/v1" "$RUNNER" "$ENROLL_TIMEOUT"
deadline=$((SECONDS + ENROLL_TIMEOUT))
until curl -s --max-time 2 "${API_URL}/robot/api/runners" | jq -e ".runners[] | select(.name == \"${RUNNER}\" and .online)" >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "the runner is not online: $(curl -s "${API_URL}/robot/api/runners")"
    sleep 1
done
log_success "The runner is online"

# The live path: the Mixer receives the end and writes the record.
QUICK=$(start_run quick)
log_info "Run of quick: ${QUICK}"
wait_record "$QUICK" || fail "no sealed record of the run ${QUICK}"
rec="${WORK_DIR}/record-${QUICK}.json"
check "$(jq -r '.entries[0].record.attrs.result' "$rec")" "passed" "The record of quick says passed"
check "$(jq -r '.entries[0].record.attrs.commit' "$rec")" "$COMMIT" "The record names the commit"
check "$(jq -r '.entries[0].record.attrs.caught_up // "no"' "$rec")" "no" "The live path wrote it"
hash=$(jq -r '.entries[0].record.attrs["report.log"] // ""' "$rec")
if [ -n "$hash" ]; then
    check "$(curl -s --max-time 5 "${API_URL}/robot/api/reports/${hash}")" "<html><body>quick</body></html>" "The report is served from the bucket"
else
    log_error "The record names no report: $(jq -c '.entries[0].record.attrs' "$rec")"
    FAILS=$((FAILS + 1))
fi
check "$(curl -s --max-time 5 "${API_URL}/robot/api/runs?runner=${RUNNER}" | jq -r '.runs[0].run')" "$QUICK" "The history shows the run"

# The catch-up: the run ends while the Mixer is down. The runner has no bus at that
# moment, keeps the end, and the restarted Mixer writes the record.
HOLD=$(start_run hold)
log_info "Run of hold: ${HOLD}"
stop_ent_mixer
log_info "Mixer stopped; the run ends in ${HOLD_SECONDS}s"
sleep $((HOLD_SECONDS + 2))
restart_ent_mixer
wait_record "$HOLD" || fail "the restarted Mixer did not write the record of ${HOLD}"
rec="${WORK_DIR}/record-${HOLD}.json"
check "$(jq -r '.entries[0].record.attrs.result' "$rec")" "passed" "The record of hold says passed"
if [ "$(jq -r '.entries[0].record.attrs.caught_up // "no"' "$rec")" = "true" ]; then
    log_info "The catch-up wrote the record of hold"
else
    log_info "The live path wrote the record of hold: the runner sent the end when the bus came back"
fi

# A second catch-up writes it no second time.
sleep 8
curl -s --max-time 5 -G "${API_URL}/api/v1/records" --data-urlencode "attr=action=robot.run.end" \
    --data-urlencode "attr=run=${HOLD}" > "${WORK_DIR}/record-${HOLD}-again.json"
check "$(jq '.entries | length' "${WORK_DIR}/record-${HOLD}-again.json")" "1" "One record of hold, after more catch-ups"

if [ "$FAILS" -ne 0 ]; then
    fail "${FAILS} checks failed. The work directory is ${WORK_DIR}"
fi
log_success "Robot runs on the Mixer: all checks passed"
