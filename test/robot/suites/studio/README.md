# Studio API suite

Studio's API, as a browser uses it, on `fluxrig-mixer-ent` with an API token and
one Rack. The Mixer has a real token (`configs/mixer/fluxrig-mixer.toml`), so the
token, the session and the header are checked the way a deployment has them.

```bash
make test-robot-studio FLUXRIG_DIR=../fluxrig
```

`make test-robot` runs it after the simulator suites.

## What it proves

| Case | What is checked |
|---|---|
| The page and its headers | `/studio/` opens with no credentials. It carries the content security policy, `nosniff` and `no-referrer`. `/` leads to `/studio/` |
| No credentials | Studio's routes and the Mixer API answer 401 |
| A wrong token | 401, and no session cookie |
| The token | A session cookie that is `HttpOnly`, `SameSite=Strict` and not the token. The session is a write session and reads the API |
| The Studio header | A write with the session and without `X-Fluxrig-Console: 1` is refused (403), and the gear goes on running. With the header, pause and resume work |
| The traffic view | A write session that follows a port opens its tap as one viewer and receives its records. When the stream ends, the tap closes |
| Retire | Through the session: a retired version cannot be activated, the active one cannot be retired, and a restore lifts the mark |
| Sign-out | Refused without the header. With it, the old cookie opens nothing |

## What it leaves out

- **Read sessions.** `fluxrig-mixer-ent` has no way to start one: only an
  extension does, such as the showcase. The refusals of a reader are checked by
  the unit tests of the engine (`pkg/mixer/api`) and of Studio (`pkg/studio`).
- **The audit trail.** This Mixer keeps none, so the runs of Studio answer 501
  here. The engine's operator actions suite checks what each action records.
