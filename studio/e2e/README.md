# End-to-end tests

These tests drive a real browser against a running Mixer with Studio
embedded (`fluxrig-mixer-ent`). They check what the unit tests cannot: that the
page loads under the Content Security Policy the Mixer sends, and that the
screens work against the real API.

## One command

```bash
make studio-e2e PW_CHANNEL=chrome
```

It builds the binaries against the engine checkout (`FLUXRIG_DIR`) and runs the
tests in four sets. Each set needs another scenario active, so each set gets a
Mixer and Racks of its own, started by `scripts/studio-preview.sh` in a
temporary directory, with a token made for the run:

| Set | Scenario | Tests |
|:--|:--|:--|
| `two-region` | the engine's `examples/scenarios/payment_switch_two_regions.yaml` | every test the other sets do not run |
| `load` | `test/robot/suites/simulator/scenario_load_run.yaml` | "starts a run of a test case", "shows the rates of a gear while a run goes on" |
| `traffic` | `e2e/fixtures/traffic_scenario.yaml` | "watches the traffic" |
| `follower` | the same as `two-region` | the same as `two-region`, through a second Mixer that does not hold the write lease |

The specs of the engine's `examples/specs` are filed in the store of each
Mixer. The sets use the ports `STUDIO_E2E_API_PORT` (18290) and
`STUDIO_E2E_NATS_PORT` (14390), and the follower set also
`STUDIO_E2E_FOLLOWER_API_PORT` (18291), so the preview of `make studio-preview` keeps
running. A test that skips fails the run: each set has the scenario its tests
need, so a skip means a test no longer finds what it expects. A set that fails
keeps its directory, with the logs of the Mixer and the Racks.
`STUDIO_E2E_SETS="traffic"` runs one set.

## The follower set

The follower set starts the Mixer of the set with the write lease on, and a
second Mixer on its NATS (`snake.external`), with the same cluster key, token
and trail keys. The preview checks that the first Mixer holds the lease and the
second does not, then the browser uses the second. Each write of Studio
there is forwarded to the holder within `mixer.forward_timeout`, and the trail
check reads the records back through the second Mixer.
`make studio-preview PREVIEW_FOLLOWER_API_PORT=<port>` starts the same pair by
hand.

## The trail check

Each set ends with "finds every write of Studio in the trail". The tests
before it keep every write the page made (a POST, PUT, PATCH or DELETE to the
API) that the Mixer accepted. The check then reads the sealed audit trail and
finds one record for each write: `rack.approve` for an approval,
`scenario.activate` for an activation, `sim.start` for the start of a run.
A write the check does not know fails it, so a new write of Studio needs
its record named in `expectedRecord` of `studio.e2e.ts`.

The check reads the trail through `GET /api/v1/records`, as the Mixer answers
it without a limit: up to `record.query_max_entries` records. It waits up to 60
seconds for the records to be sealed. Chrome does not give Playwright the body
of Studio's requests, so a record whose object comes from the body (the
gear of a `sim.*` command) is matched on its action.

## Against a Mixer started by hand

The tests also run against a Mixer that is already running:

- `api.auth_token` set, and the token in `FLUXRIG_API_TOKEN`.
- The scenario of the set active, with its Racks approved and running.

`make studio-preview PREVIEW_SPECS_DIR=<the engine's examples/specs> PREVIEW_SCENARIO=<the scenario>`
sets this up.

## Run

```bash
cd studio
npm ci
FLUXRIG_API_TOKEN=... PW_CHANNEL=chrome npm run e2e
# with make studio-preview, the token is in ~/.cache/fluxrig/studio-preview-token
```

`PW_CHANNEL=chrome` uses the Chrome of the machine. Without it, install the
Playwright browser first: `npx playwright install chromium`.

The tests leave the Racks and the active scenario as they found them. They add
versions to the scenario store, which cannot be removed, so use a Mixer that can
be thrown away.
