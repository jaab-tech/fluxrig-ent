#!/usr/bin/env bash
# Runs a Mixer with Studio and the Racks of a scenario, for looking at the
# Studio by hand. It is a development aid: nothing here is a deployment.
#
#   scripts/studio-preview.sh start
#   scripts/studio-preview.sh stop
#
# Everything comes from the environment, set by `make studio-preview`:
#   PREVIEW_DIR         where the binaries, data, logs and pid files go
#   PREVIEW_API_PORT    the Mixer API and Studio port
#   PREVIEW_NATS_PORT   the bus port
#   PREVIEW_SCENARIO    the scenario file to upload and activate
#   PREVIEW_SPECS_DIR   optional: a directory of specs, seen as ./specs by the Mixer and
#                       the Racks, which run in $PREVIEW_DIR/work. A scenario that names
#                       spec_path: specs/x.yaml finds its file there. The engine's
#                       examples/ is seen as ./examples the same way.
#   PREVIEW_TIMEOUT     seconds to wait for each step
#   PREVIEW_TOKEN_FILE  the API token, made once and kept: outside the checkout, so that
#                       the preview of another worktree takes the same token
#   FLUXRIG_ABS         the engine checkout to build against (needs api.RegisterExtension)
#   PREVIEW_FOLLOWER_API_PORT
#                       optional: start a second Mixer on this API port, on the same NATS
#                       (snake.external). Both Mixers run with the write lease; the first
#                       holds it, so the second is a follower that forwards writes.
#
# The engine is linked through a temporary go.mod, so this repository's go.mod
# and go.sum are never touched.
set -euo pipefail

: "${PREVIEW_DIR:?}" "${PREVIEW_API_PORT:?}" "${PREVIEW_NATS_PORT:?}" "${PREVIEW_TIMEOUT:?}"
root="$(cd "$(dirname "$0")/.." && pwd)"
bin="$PREVIEW_DIR/bin"
api="http://localhost:$PREVIEW_API_PORT/api/v1"

stop() {
  local f pid
  for f in "$PREVIEW_DIR"/*.pid; do
    [ -e "$f" ] || continue
    pid="$(cat "$f")"
    if kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null || true; fi
    rm -f "$f"
  done
}

# wait_for runs a command until it succeeds or the timeout passes.
wait_for() {
  local what="$1"; shift
  local end=$((SECONDS + PREVIEW_TIMEOUT))
  until "$@" >/dev/null 2>&1; do
    if [ "$SECONDS" -ge "$end" ]; then
      echo "studio-preview: timed out after ${PREVIEW_TIMEOUT}s waiting for $what" >&2
      echo "studio-preview: see the logs in $PREVIEW_DIR/logs" >&2
      exit 1
    fi
    sleep 0.5
  done
}

port_free() { ! ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$1$"; }

call() { curl -fsS -H "Authorization: Bearer $token" "$@"; }

start() {
  : "${PREVIEW_SCENARIO:?}" "${FLUXRIG_ABS:?}" "${PREVIEW_TOKEN_FILE:?}"
  command -v jq >/dev/null || { echo "studio-preview: jq is needed" >&2; exit 1; }
  [ -f "$PREVIEW_SCENARIO" ] || { echo "studio-preview: no scenario at $PREVIEW_SCENARIO" >&2; exit 1; }
  grep -q 'func RegisterExtension' "$FLUXRIG_ABS"/pkg/mixer/api/*.go 2>/dev/null || {
    echo "studio-preview: the engine at $FLUXRIG_ABS has no api.RegisterExtension." >&2
    echo "studio-preview: point FLUXRIG_DIR at a checkout that has the extension hook." >&2
    exit 1
  }

  stop
  # A Mixer that was just stopped takes a moment to release its ports.
  for port in "$PREVIEW_API_PORT" "$PREVIEW_NATS_PORT"; do
    wait_for "port $port to be free (another process may hold it; set PREVIEW_API_PORT or PREVIEW_NATS_PORT)" port_free "$port"
  done
  if [ -n "${PREVIEW_FOLLOWER_API_PORT:-}" ]; then
    wait_for "port $PREVIEW_FOLLOWER_API_PORT to be free (set PREVIEW_FOLLOWER_API_PORT)" port_free "$PREVIEW_FOLLOWER_API_PORT"
  fi
  rm -rf "$PREVIEW_DIR/data" "$PREVIEW_DIR/logs" "$PREVIEW_DIR/work" "$PREVIEW_DIR/follower"
  mkdir -p "$bin" "$PREVIEW_DIR/data" "$PREVIEW_DIR/logs" "$PREVIEW_DIR/work"
  # The engine's example scenarios name their specs as examples/specs/x.yaml,
  # relative to where each process runs.
  ln -s "$FLUXRIG_ABS/examples" "$PREVIEW_DIR/work/examples"
  if [ -n "${PREVIEW_SPECS_DIR:-}" ]; then
    [ -d "$PREVIEW_SPECS_DIR" ] || { echo "studio-preview: PREVIEW_SPECS_DIR $PREVIEW_SPECS_DIR is not a directory" >&2; exit 1; }
    ln -s "$(cd "$PREVIEW_SPECS_DIR" && pwd)" "$PREVIEW_DIR/work/specs"
  fi

  # The token survives a restart and a change of worktree, so a browser tab and a
  # saved token keep working. It has no character that is easy to mistake for
  # another (0 and o, 1 and l), so it can be typed from a screen.
  mkdir -p "$(dirname "$PREVIEW_TOKEN_FILE")"
  [ -s "$PREVIEW_TOKEN_FILE" ] || (umask 077; head -c 512 /dev/urandom | tr -dc 'a-km-np-z2-9' | head -c 20 > "$PREVIEW_TOKEN_FILE")
  chmod 600 "$PREVIEW_TOKEN_FILE"
  token="$(cat "$PREVIEW_TOKEN_FILE")"

  echo "studio-preview: building against $FLUXRIG_ABS"
  sed "s#^replace github.com/jaab-tech/fluxrig => .*#replace github.com/jaab-tech/fluxrig => $FLUXRIG_ABS#" "$root/go.mod" > "$PREVIEW_DIR/go.mod"
  cp "$root/go.sum" "$PREVIEW_DIR/go.sum"
  (cd "$root" && go build -modfile="$PREVIEW_DIR/go.mod" -o "$bin/fluxrig-mixer-ent" ./cmd/fluxrig-mixer-ent \
    && go build -modfile="$PREVIEW_DIR/go.mod" -o "$bin/fluxrig-ent" ./cmd/fluxrig-ent)

  # The audit trail is on, so that what is done in Studio can be read back.
  # The key is made for this run and goes with its data: a preview, not a trail to keep.
  rm -rf "$PREVIEW_DIR/keys"; mkdir -p "$PREVIEW_DIR/keys"
  "$bin/fluxrig-ent" record keygen --out "$PREVIEW_DIR/keys/record.key" >/dev/null
  cp "$PREVIEW_DIR/keys/record.key.pub" "$PREVIEW_DIR/keys/trusted-signers.txt"

  cat > "$PREVIEW_DIR/mixer.toml" <<TOML
[base]
name      = "studio-preview"
state_dir = "$PREVIEW_DIR/data"

[logging]
level    = "info"
filename = "$PREVIEW_DIR/logs/mixer.log"

[api]
port       = $PREVIEW_API_PORT
auth_token = "$token"
# The e2e sets and the load tool sign in many times a minute, all from this
# machine. The Mixer's sign-in limits would refuse them, so they are off here.
signin_limit             = 0
signin_limit_per_address = 0

[snake]
port = $PREVIEW_NATS_PORT
url  = "nats://localhost:$PREVIEW_NATS_PORT"

[store]
dir = "$PREVIEW_DIR/data"

[record]
enabled              = true
seal_interval        = "5s"
signing_key_file     = "$PREVIEW_DIR/keys/record.key"
trusted_signers_file = "$PREVIEW_DIR/keys/trusted-signers.txt"
TOML
  if [ -n "${PREVIEW_FOLLOWER_API_PORT:-}" ]; then
    printf '\n[registry]\nlease_enabled = true\n' >> "$PREVIEW_DIR/mixer.toml"
  fi
  chmod 600 "$PREVIEW_DIR/mixer.toml"
  (cd "$PREVIEW_DIR/work"; nohup "$bin/fluxrig-mixer-ent" -c "$PREVIEW_DIR/mixer.toml" > "$PREVIEW_DIR/logs/mixer.out" 2>&1 & echo $! > "$PREVIEW_DIR/mixer.pid")
  wait_for "the Mixer API" curl -fsS "$api/health"

  # The Racks the scenario names under its top-level `racks:` key.
  racks="$(awk '/^racks:/{r=1; next} /^[^ #]/{r=0} r && /^[[:space:]]*-[[:space:]]*name:/{gsub(/.*name:[[:space:]]*/,""); gsub(/["\047]/,""); print}' "$PREVIEW_SCENARIO")"
  [ -n "$racks" ] || { echo "studio-preview: the scenario names no Racks" >&2; exit 1; }
  for r in $racks; do
    mkdir -p "$PREVIEW_DIR/$r/data" "$PREVIEW_DIR/$r/logs"
    cat > "$PREVIEW_DIR/$r/rack.toml" <<TOML
[base]
name      = "$r"
state_dir = "$PREVIEW_DIR/$r/data"

[logging]
level    = "info"
filename = "$PREVIEW_DIR/$r/logs/rack.log"

[snake]
url = "nats://localhost:$PREVIEW_NATS_PORT"

[store]
dir = "$PREVIEW_DIR/$r/data"

[telemetry]
service_name = "flux-rack-$r"
TOML
    (cd "$PREVIEW_DIR/work"; nohup "$bin/fluxrig-ent" run -c "$PREVIEW_DIR/$r/rack.toml" > "$PREVIEW_DIR/logs/$r.out" 2>&1 & echo $! > "$PREVIEW_DIR/$r.pid")
  done

  # Each Rack enrolls and waits for approval; approve it, as an operator would.
  for r in $racks; do
    wait_for "Rack $r to enroll" bash -c "curl -fsS -H 'Authorization: Bearer $token' '$api/racks' | jq -e '.[] | select(.name==\"$r\")'"
    id="$(call "$api/racks" | jq -r ".[] | select(.name==\"$r\") | .machine_id")"
    call -X POST -H 'Content-Type: application/json' -d '{}' "$api/racks/$id/approve" >/dev/null
  done

  # The specs of the directory are filed in the store, so that a scenario can name
  # them as name:tag. A file that is not a spec is left out.
  if [ -n "${PREVIEW_SPECS_DIR:-}" ]; then
    for f in "$PREVIEW_SPECS_DIR"/*.yaml; do
      [ -e "$f" ] || continue
      if filed="$(call -X POST --data-binary @"$f" "$api/specs" 2>/dev/null)"; then
        echo "studio-preview: spec $(echo "$filed" | jq -r '.urn // .name // empty')"
      fi
    done
  fi

  urn="$(call -X POST --data-binary @"$PREVIEW_SCENARIO" "$api/scenarios" | jq -r '.name + "/" + .tag')"
  call -X POST "$api/scenarios/$urn/activate" >/dev/null

  [ -z "${PREVIEW_FOLLOWER_API_PORT:-}" ] || start_follower

  echo
  echo "studio-preview: ready. Scenario $urn is active on: $(echo $racks | tr '\n' ' ')"
  echo "  studio    http://localhost:$PREVIEW_API_PORT/studio/"
  for ip in $(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.' | grep -vE '^172\.(1[6-9]|2[0-9]|3[01])\.0\.1$' | head -3); do
    echo "            http://$ip:$PREVIEW_API_PORT/studio/"
  done
  [ -z "${PREVIEW_FOLLOWER_API_PORT:-}" ] || echo "  follower  http://localhost:$PREVIEW_FOLLOWER_API_PORT/studio/ (a Mixer without the lease)"
  echo "  token     $PREVIEW_TOKEN_FILE"
  echo "  logs      $PREVIEW_DIR/logs"
  echo "  audit     $bin/fluxrig-ent record query --api-url http://localhost:$PREVIEW_API_PORT --api-token \"\$(cat $PREVIEW_TOKEN_FILE)\""
  echo "  stop      make studio-preview-stop"
}

# start_follower starts a second Mixer on the NATS of the first, once the first
# holds the write lease. It shares the cluster key, so it opens the same stores,
# and the token and the trail keys, so a session and a record made through one
# Mixer are good on the other.
start_follower() {
  local f="$PREVIEW_DIR/follower"
  wait_for "the first Mixer to hold the write lease" bash -c "curl -fsS '$api/health' | jq -e '.lease.held == true'"
  wait_for "the cluster key of the first Mixer" test -s "$PREVIEW_DIR/data/cluster.key"
  mkdir -p "$f/data"
  cp "$PREVIEW_DIR/data/cluster.key" "$f/data/cluster.key"
  chmod 600 "$f/data/cluster.key"
  cat > "$f/mixer.toml" <<TOML
[base]
name      = "studio-preview-follower"
state_dir = "$f/data"

[logging]
level    = "info"
filename = "$PREVIEW_DIR/logs/follower.log"

[api]
port       = $PREVIEW_FOLLOWER_API_PORT
auth_token = "$token"
# The e2e sets and the load tool sign in many times a minute, all from this
# machine. The Mixer's sign-in limits would refuse them, so they are off here.
signin_limit             = 0
signin_limit_per_address = 0

[snake]
external = true
url      = "nats://localhost:$PREVIEW_NATS_PORT"

[store]
dir = "$f/data"

[registry]
lease_enabled = true

[record]
enabled              = true
seal_interval        = "5s"
signing_key_file     = "$PREVIEW_DIR/keys/record.key"
trusted_signers_file = "$PREVIEW_DIR/keys/trusted-signers.txt"
TOML
  chmod 600 "$f/mixer.toml"
  (cd "$PREVIEW_DIR/work"; nohup "$bin/fluxrig-mixer-ent" -c "$f/mixer.toml" > "$PREVIEW_DIR/logs/follower.out" 2>&1 & echo $! > "$PREVIEW_DIR/follower.pid")
  wait_for "the follower's API" curl -fsS "http://localhost:$PREVIEW_FOLLOWER_API_PORT/api/v1/health"
  curl -fsS "http://localhost:$PREVIEW_FOLLOWER_API_PORT/api/v1/health" | jq -e '.lease.held == false' >/dev/null || {
    echo "studio-preview: the follower holds the write lease; the first Mixer should" >&2
    exit 1
  }
}

case "${1:-}" in
  start) start ;;
  stop) stop; echo "studio-preview: stopped" ;;
  *) echo "usage: $0 start|stop" >&2; exit 2 ;;
esac
