<!-- Copyright (c) 2026 JAAB Tech SAS, Uruguay All Rights Reserved -->

# Changelog

## [v0.2.2] - 2026-12-14

### Changed

- **Built with Go 1.27.5**, the version the engine now requires. The engine
  also moves to Bento v1.23.0 and DuckDB 2.0.1.

### Fixed

- **Built with Go 1.26.12, `golang.org/x/net` v0.64.0 and `go-openapi/swag`
  v0.27.1**, the same security updates as the engine. `govulncheck` finds
  nothing.

## [v0.2.1] - 2026-12-08

### Changed

- **`sim_load` refuses the run-level `warmup` and `report`.** It read them and
  applied neither. A scenario that sets them is refused at import, as any key a
  gear does not declare. The run's report is its closing event, on the out port
  and in the audit trail.

## [v0.2.0] - 2026-12-07

### Added

- **`sim_load`** (experimental). It runs a load test across `sim_source`,
  `sim_responder` and observer gears, stops it in phases, judges it by the
  criteria of its test case (`pass`, `fail`, `inconclusive` or
  `not_evaluated`), and seals the evidence in the engine's audit trail.
- `sim_source` and `sim_responder` report each run.

### Changed

- Pinned to fluxrig v0.17.0 and its reference spec `v3.1.0`, so
  `sim_responder` echoes DE 41.
- `sim_source` applies the rate that `sim.start` carries.

### Fixed

- Built with `golang.org/x/net` v0.62.0 and `klauspost/compress` v1.20.2
  (GO-2026-6866, GO-2026-6860, GO-2026-6865).

### Security

- A run report is kept only from the Rack its target is declared on, so each
  target names its `rack`. This holds with a NATS user for each Rack: the
  engine's embedded NATS has none.

## [v0.1.7] - 2026-11-23

### Changed

- Built and tested against fluxrig v0.16.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. In fluxrig v0.16.0 a Coat Check daemon sends the
  timeouts that it lost before, and that event does not mean that no reply
  came. Upgrade all the Racks that use the same Coat Check bucket in one
  maintenance window. Read its notes before you upgrade.

### Fixed

- Built with Go 1.26.11, which fixes GO-2026-6859 in `net/http`: with
  `MaxBytesReader`, an HTTP/1 handler that reads the request body while it
  writes the response header can crash the server.

## [v0.1.6] - 2026-11-21

### Fixed

- Built and tested against fluxrig v0.15.1, and the release pins the engine to
  that version. In fluxrig v0.15.0 the Mixer dropped the push of the active
  scenario that follows an enrollment: a Rack that restarted ran its saved
  copy, and a Rack that was down during an activation did not get the
  scenario when it came back. v0.15.1 fixes it and adds
  `enrollment.push_timeout`. The unit tests, the e2e suite (4 of 4) and the
  Robot suites (25 of 25) pass on it.

## [v0.1.5] - 2026-11-21

### Changed

- Built and tested against fluxrig v0.15.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. fluxrig v0.15.0 runs Mixer high availability on an
  external NATS, and the Mixer and every Rack must run the same version. Read
  its notes before you upgrade.

## [v0.1.4] - 2026-11-01

### Changed

- Built and tested against fluxrig v0.14.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. fluxrig v0.14.0 refuses a gear option that the gear
  does not declare, adds durable connection events, and refuses a Wasm module
  from the catalog with no valid signature. Read its notes before you upgrade.

## [v0.1.3] - 2026-10-25

### Security

- **Built with Go 1.26.10 and `golang.org/x/net` v0.60.0.** The build used Go
  1.26.4 and `x/net` v0.59.0. `govulncheck` reports no reachable vulnerability
  now. The engine release fluxrig v0.13.1 makes the same change, and it closed
  23 reachable vulnerabilities there, 18 in the Go standard library and 5 in
  `x/net`. A binary built from an earlier release, or one you build with an
  older Go, still carries them.

### Changed

- Built and tested against fluxrig v0.13.1, and the release pins the engine
  to that version. The unit tests, the e2e suite (4 of 4) and the Robot
  suites (25 of 25) pass on it. fluxrig v0.13.1 pushes the active scenario to
  a Rack that an operator approves, bounds the dead letter publish and the
  approval push with timeouts, and moves the build to Go 1.26.10. Read its
  notes before you upgrade.

## [v0.1.2] - 2026-10-20

### Changed

- The examples, the e2e scenarios and the Robot suites reference the engine's
  ISO 8583 reference spec as `iso8583-v87-ascii:v3.0.0`. fluxrig v0.13.0 gives
  that spec a standard bitmap and the new version: a scenario that names
  `iso8583-v87-ascii:v2.2.0` keeps the old layout, so change the reference
  and upload the new spec to the Mixer.
- Built and tested against fluxrig v0.13.0, and the release pins the engine
  to that version. The unit tests, the e2e suite (4 of 4) and the Robot
  suite (25 of 25) pass on it. Read the fluxrig v0.13.0 notes before you
  upgrade: the registry moved to the bus, and the Mixer refuses to start
  without `api.auth_token`.
- The test configurations follow the engine's fail-fast validation, which
  refuses a stray or misspelled key and a duration that does not parse.

## [v0.1.1] - 2026-09-28

### Added

- `sim_source`/`sim_responder`: `deterministic_clock` (default `false`,
  unchanged behavior). When set, `$NOW` derives from the seed instead of
  the wall clock, so seeded output stays reproducible run to run.
- `sim_responder`: `seed` (default `0`, unchanged behavior), seeding its
  RNG the same way `sim_source.seed` already does; `sim.reset` now
  reseeds it too.

### Fixed

- `sim_source`/`sim_responder`: field selection, macro expansion and
  override lookups that iterate a Go map (`selectMTI`, the Set-override
  loop, the Default/Rules loops, `macroENUM`) now sort keys first, so
  output under an identical seed no longer varies run to run.
- `sim_source`: a data race between `Start` writing `g.emit` and the
  generation goroutine reading it unlocked; the value is now snapshotted
  before the goroutine starts.
- `sim_source`: `calculateInterval` only rejected `tps <= 0`; a `NaN` or
  extreme TPS from `sim.rate` (parsed with `strconv.ParseFloat`, which
  accepts `"nan"`/`"inf"` without error) reached `time.NewTicker`/`.Reset`
  and panicked. Guarded at every parse site and clamped in
  `calculateInterval` itself.
- `sim_source`: the control loop never stopped on its own cancellation
  signal (`ctrlCancel` was declared but never assigned), and a second
  `Start` could race a second control loop against the first. Wired to a
  real `context.CancelFunc`, with re-entrant `Start` guarded.
- `sim_source`: `sim.start`/`sim.reset` began a new generation loop
  without waiting for the previous one to actually exit, so both could
  emit briefly at once. The old loop is now waited on before the new one
  starts.
- `sim_source`: `resolveFieldMap`/`expandMacro` silently accepted a
  mistyped field key or unknown macro. Now validated the same way
  `sim_responder` already validates its own config.
- `license.File.Verify` panicked on a nil receiver (latent; no call site
  passes one today, guarded anyway).

Pairs with fluxrig v0.12.0.

## [v0.1.0] - 2026-09-24

### Added
- `sim_source`: deterministic ISO8583 traffic generator, spec-driven
  synthesis, `$PAN`/`$STAN`/`$RRN`/`$SEQ`/`$RAND`/`$UUID`/`$NOW`/`$ENUM`/`$INVALID`/`$AUTH`
  macros, constant/ramp rate shapes (poisson and spike fail fast as roadmap),
  `on_load`/`on_control` triggers (`on_schedule` fails fast as roadmap),
  runtime `sim.start`/`sim.stop`/`sim.rate`/`sim.reset` control commands, kept live
  across any number of stops and restarts. It is a logic gear: it resolves a
  message's fields from the spec and emits a fields-only fluxMsg, and never packs
  or parses ISO8583 wire bytes itself. Reading each generated message's reply and
  scoring it against what the request should produce is `sim_validator`, a
  roadmap companion gear.
  A `timezone` setting (local, GMT or a zone name) chooses the clock that `$NOW` and
  `$RRN` render in both gears.
  A date or a time is written in the layout the spec declares for its field, and an
  expiry date (DE 14, `YYMM`) is generated `expiry_months` ahead (24 by default) so the
  card it belongs to has not expired.
  `expired_percent` makes a share of them already expired, drawn from the seed, for
  scenarios that exercise the decline for an expired card.
- `sim_responder`: authorizer simulator with spec-derived response MTIs,
  conditional decline rules with per-rule delay override, echo semantics.
- `fluxrig-ent` and `fluxrig-mixer-ent`: the engine's Rack and Mixer with these
  gears registered, built here with `make build`. The engine's own binaries do not
  contain them, and its repository does not name this module.
- Two kinds of test for the gears, both against the enterprise binaries and both
  covering only the enterprise gears. `make test-e2e` runs four shell tests that start
  a real Mixer and Rack: the gear catalog of the enterprise Mixer against the
  open-source one, `sim_source` generating traffic, `sim_responder` answering
  requests over a socket, and the Mixer's `sim.start` and `sim.stop` reaching a
  `sim_source` that was running before the Rack rejoined the Mixer. `make test-robot` runs 25 Robot tests that check the gears in
  detail, on the engine's Robot runner.
- `LICENSE`: Business Source License 1.1, no Additional Use Grant. Reading the
  source and any non-production use (development, testing, evaluation) is
  free. Production use, including offering the Licensed Work to third parties
  as a product, a service, or a hosted offering, needs a separate commercial
  licence. Each release converts to Apache License 2.0 four years after it
  ships.
- A signed licence file, checked once at startup by `fluxrig-mixer-ent` only (a
  Rack cannot run without enrolling to a Mixer, so checking there covers both).
  `FLUXRIG_LICENSE_FILE` names its path; unset, a Mixer looks for
  `fluxrig-license.json` next to where it runs. No file, an unverifiable one, or
  one whose window does not cover the running build logs a warning naming the
  affected gears (`sim_source`, `sim_responder`) as running in evaluation mode
  and points to `https://fluxrig.org/docs/enterprise/licensing`; it never blocks
  startup. Replacing the file takes effect on the Mixer's next restart.

Pairs with fluxrig v0.11.0.
