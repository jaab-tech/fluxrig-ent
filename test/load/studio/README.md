# Studio load

`studio-load` opens many browsers on one Mixer and measures what the Mixer gives them. It answers
how many browsers a given Mixer serves, on a given machine, with a given scenario.

Each browser:

- signs in with the API token;
- asks for `GET /api/v1/racks` and `GET /api/v1/entities/stats` every poll interval, as the canvas
  does (5 s);
- may hold one event stream: the traffic view (`-traffic-share`) or the log tail (`-logs-share`).

The number of browsers rises in steps. Each step prints:

| Column | What it is |
|---|---|
| `polls ok` | Polls answered with 200 during the step |
| `p50`, `p95`, `max` | Latency of those polls |
| `streams open` | Event streams open at the end of the step |
| `stream fails` | Streams refused or broken during the step |
| `events/s` | Events the streams received, per second |
| `cpu % core` | CPU of the Mixer process, in percent of one core (Linux, with `-pid`) |
| `rss MiB` | Resident memory of the Mixer process (Linux, with `-pid`) |
| `refused` | Polls not answered with 200, by status (`429`, `503`, `timeout`, `error`) |

## Run

```bash
FLUXRIG_API_TOKEN=... go run ./test/load/studio \
  -url http://127.0.0.1:8090 \
  -steps 10,25,50,100,200 -hold 2m \
  -traffic rack-1:decode-request.out,decode-reply.out -traffic-share 0.5 -logs-share 0.2 \
  -pid "$(pgrep -f fluxrig-mixer-ent)"
```

For a Mixer in a container, `-pid` is the process as the host sees it:
`docker inspect -f '{{.State.Pid}}' <container>`. Run the tool on the same host, so `/proc` is the
Mixer's.

## What the numbers mean

- The browsers sign in with the token, so their sessions write. A write session that watches
  traffic opens and renews the taps, which a read session does not. The load is at least that of
  the same number of readers.
- The tool runs on the machine it measures, and takes CPU there too. Report the machine, what
  else ran on it, the scenario and its rate with every result.
- With `api.max_read_sessions` or `api.read_session_max_requests` set, refusals show as `503` at
  sign-in and `429` on a poll. The tool signs in with the token, which those caps do not count:
  test the caps with the extension that starts read sessions.
- The Mixer limits sign-in attempts: `api.signin_limit` in total and
  `api.signin_limit_per_address` from one address, in each `api.signin_limit_interval`. Every
  browser signs in once, from the machine of the tool. Set both limits to `0` on the Mixer under
  test, or set them above the number of browsers of the largest step. A refused sign-in stops the
  run with `sign-in answered 429 Too Many Requests`.
