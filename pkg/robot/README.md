<!-- Copyright (c) 2026 JAAB Tech SAS, Uruguay All Rights Reserved -->

# The Robot runner

A node of kind `robot-runner` runs the Robot suites of its catalog at a trunk
commit, when the Mixer asks. It is the `fluxrig-ent` binary with
`rack.kind = "robot-runner"` in its configuration. It enrolls, is approved,
suspended and removed like a Rack, and never gets a scenario.

```toml
[base]
name = "runner-a"

[rack]
kind = "robot-runner"
```

The catalog is `$FLUXRIG_ROBOT_CATALOG`, or `robot-catalog.yaml` in
`base.state_dir`. [examples/robot/robot-catalog.yaml](../../examples/robot/robot-catalog.yaml)
shows every setting. The runner reads it at its first session.

## What a run does

1. The Mixer sends `start` with a suite of the catalog and a commit hash. There
   are no free arguments: the suite names the repository and the `make` target.
2. The runner answers at once, with the run ID and the subject of its events,
   or refuses (busy, unknown suite, no Toxiproxy for a chaos suite).
3. It fetches the trunk of the repository into its clone and refuses a commit
   the trunk does not contain. The refusal is the `run.end` of the run, with
   the outcome `refused`.
4. It checks the commit out in a worktree of the run and runs `make <target>`
   there, in a process group of its own, with `FLUXRIG_TEST_PORT_OFFSET` (one
   of `settings.port_offsets`) and `FLUXRIG_ROBOT_EVENTS`.
5. It publishes each line the Robot listener writes, as it comes.
6. At the end, it publishes `run.end` and removes the worktree. The events,
   `make.log` and the Robot results stay.

A stop sends SIGTERM to the process group, so the suite's teardown runs, and
SIGKILL after `settings.stop_timeout`. A run longer than its timeout ends the
same way, with the outcome `timeout`.

The Robot harness starts each Mixer and Rack of a suite in a session of its
own (`setsid`), so the signal reaches them only through Robot's teardown,
which stops them. When the teardown does not finish within `stop_timeout`
and Robot is killed, they keep running. The next run at that port offset
then stops at the suite's own port check (`robot-prep`), which names the
process that holds the port and leaves it alone.

A load or chaos suite runs alone: the runner refuses to start it while another
run goes, and refuses any run while it goes. The number of port offsets caps
the functional runs at once. A chaos suite starts its own Toxiproxy server,
so the runner offers chaos suites only when it finds `settings.toxiproxy`
(default `toxiproxy-server`) on the PATH.

The runs belong to the process, not to a session: a reconnect to the bus does
not stop them. Events published while the bus is down are lost. When the node
stops, the binary stops its runs and waits for their teardown.

The runner keeps the `run.end` event of each run for `settings.ended_keep`
(default `24h`), also when it had no bus at that moment, and gives them to the
Mixer that asks (`{"op":"ended"}`). The ends live in memory: a runner that
restarts keeps none.

## Subjects

Both on core NATS, with no stream.

| Subject | What |
|:--|:--|
| `flux.robot.ctrl.<runner>` | Request and reply, JSON. `{"op":"catalog"}`, `{"op":"runs"}`, `{"op":"ended"}`, `{"op":"start","suite":"topology","commit":"<hash>"}`, `{"op":"stop","run":"<id>"}` |
| `flux.robot.run.<runner>.<run>` | The events of one run, JSON, one per message |

An events subject has one token more than a control subject, so no runner
name makes the two meet.

A reply has `code`: `ok`, `bad_request`, `unknown_suite`, `busy`,
`no_toxiproxy` or `unknown_run`, and `error` when it is not `ok`.

Every event has `runner`, `run` and `event`. The runner's own events:

| Event | Fields |
|:--|:--|
| `run.prepare` | `suite`, `commit` as asked |
| `run.start` | `suite`, `commit` (the full hash), `target`, `port_offset` |
| `run.end` | `outcome` (`passed`, `failed`, `refused`, `stopped`, `timeout`, `error`), `error`, `suite`, `class`, `commit`, `port_offset`, `exit_code`, `elapsed_ms`, `binaries` (SHA-256 of each file in the tree's `bin/`), `files` (the Robot result files by kind), `host`, `load_start`, `load_end`, `others` (the runs that overlapped this one) |

Between them come the lines of the Robot listener (`suite.start`, `test.end`
and the rest). Their format is in the engine's `test/robot/lib/RunEvents.py`.

The events of a run start as soon as `start` is answered. Subscribe to
`flux.robot.run.<runner>.*` before sending it, or the first events can pass
before the subscription.

## Reports

At the end of a run, the runner files its Robot reports (`log.html`,
`report.html`, `output.xml`) in the object store `settings.reports_bucket`
(default `fluxrig_robot_reports`), each named by the SHA-256 of its content.
A report that the bucket already has is not sent again. Filing has
`settings.file_timeout`. `run.end` names each report by its hash in `reports`,
and says in `reports_error` what was not filed. The Mixer creates the bucket.

## The Mixer side

`fluxrig-mixer-ent` serves the runners to a browser session and writes the
runs in the audit trail. A start goes to a runner only when the runner is
active in the registry.

| Route | What |
|:--|:--|
| `GET /robot/api/runners` | The runners, with their status and whether they are online |
| `GET /robot/api/runners/<runner>/catalog` | The suites the runner offers |
| `GET /robot/api/runners/<runner>/runs` | The runs that go |
| `POST /robot/api/runners/<runner>/runs` | Start a run: `{"suite":"topology","commit":"<hash>"}` |
| `DELETE /robot/api/runners/<runner>/runs/<run>` | Stop a run |
| `GET /robot/api/runners/<runner>/events` | The events of the runner as server-sent events. With `?run=<id>`, the events of one run, ending after its `run.end` |
| `GET /robot/api/reports/<hash>` | One report from the bucket |
| `GET /robot/api/runs` | The ended runs, newest first, from the audit trail. `?runner=` and `?limit=` filter them |

All routes need a session. A read session reaches the routes that only read,
except the history, which reads the audit trail. A report runs its own
scripts, so the Mixer serves it in a sandbox with no origin: it cannot read
the session or call the Mixer.

The audit trail gets `robot.run.start` and `robot.run.stop`, with the
outcome `refused` when the runner refused, and `robot.run.end` with the
outcome, the commit, the hashes of the reports and the time of the end
(`ended_at`). In a cluster every Mixer receives the end of a run, and the
Mixer that holds the write lease writes the record.

The end of a run goes on core NATS, so a Mixer that is down at that moment
does not receive it. The catch-up makes the record safe. Each
`FLUXRIG_ROBOT_CATCHUP_INTERVAL`, the Mixer that holds the lease asks the
online runners for the ends they keep. It reads the trail for the ends older
than `FLUXRIG_ROBOT_CATCHUP_GRACE`, and writes the record of each run that
the trail does not have, with `caught_up=true`. The first catch-up comes one
grace after the Mixer starts. When the Mixer cannot read the whole answer of
the trail, it writes nothing that time.

The options come from the environment of the Mixer:

| Variable | Default | What |
|:--|:--|:--|
| `FLUXRIG_ROBOT_REPORTS_BUCKET` | `fluxrig_robot_reports` | The bucket of the reports. It must be the runners' `reports_bucket` |
| `FLUXRIG_ROBOT_REPORTS_REPLICAS` | `1` | Copies of the bucket in a cluster |
| `FLUXRIG_ROBOT_REPORTS_MAX_AGE` | `720h` | A report older than this is removed |
| `FLUXRIG_ROBOT_REPORTS_MAX_BYTES` | `1073741824` | The size of the bucket. When it is full, the oldest reports go |
| `FLUXRIG_ROBOT_REQUEST_TIMEOUT` | `5s` | How long the Mixer waits for a runner to answer |
| `FLUXRIG_ROBOT_BUCKET_RETRY` | `10s` | The wait before the Mixer tries again to create the bucket |
| `FLUXRIG_ROBOT_CATCHUP_INTERVAL` | `5m` | How often the catch-up runs |
| `FLUXRIG_ROBOT_CATCHUP_GRACE` | `3m` | How old an end must be before the catch-up checks it. Keep it longer than `record.seal_interval` (default `60s`): a record is found only once it is sealed |

A value that is not valid stops the Mixer before it starts.
