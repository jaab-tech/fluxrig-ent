<!-- Copyright (c) 2026 JAAB Tech SAS, Uruguay All Rights Reserved -->

# fluxrig Studio

The web interface of `fluxrig-mixer-ent`. It is a React application built with
Vite. The Mixer embeds the build and serves it at `/studio/`, with the API
calls on the same origin. Studio has no server of its own.

## Layout

| Path | What |
|:--|:--|
| `src/` | The application. One directory per screen (`topology`, `scenarios`, `runs`, `traffic`, `audit`, `logs`, `mixer`, `store`), with `api/` (the typed client of the Mixer's API), `session/` (sign-in), `shell/` (the frame and the navigation) and `components/` |
| `src/api/` | `schema.d.ts` is generated from the engine's OpenAPI spec by `make studio-api`. Do not edit it |
| `third_party/finos-calm/` | The source of the CALM diagram and the CALM types, vendored from a pinned commit of [finos/architecture-as-code](https://github.com/finos/architecture-as-code) |
| `e2e/` | The end-to-end tests, in Playwright. See [e2e/README.md](e2e/README.md) |
| `scripts/` | `gen-api.mjs` (the typed client), `update-calm.sh` (the vendored CALM source) |
| `../pkg/studio/web/` | The build. The Mixer embeds it |
| `../pkg/studio/` | The Go side: the extension that serves the build, and the routes under `/studio/api/` that only Studio calls |

## Commands

Run them from the root of the repository. They need Node at the version in
`.nvmrc` (26).

| Command | What it does |
|:--|:--|
| `make studio` | Installs the locked packages and builds into `pkg/studio/web` |
| `make studio-check` | Lint, type check and unit tests. It fails when `pkg/studio/web` does not match the source |
| `make studio-preview` | Starts a Mixer with Studio and the Racks of a scenario, and prints the address of Studio and the file of the token. `make studio-preview-stop` stops them |
| `make studio-e2e` | The end-to-end tests, each set on a Mixer of its own |
| `make studio-api` | Generates the typed client from the engine's spec (`FLUXRIG_SWAGGER` names another spec) |
| `make studio-audit` | Fails when a package of the bundle has a known vulnerability |

`studio-preview` and `studio-e2e` build the binaries against an engine
checkout, `FLUXRIG_DIR` (default `../fluxrig`). They do not change `go.mod`.
The preview keeps its token in `~/.cache/fluxrig/studio-preview-token`, so a
second worktree uses the same one.

## Why the build is committed

`go build` must work with no Node on the machine, and a release must contain
the exact files that the Mixer serves. So the output of `make studio` is in
git, and `make studio-check` (also in CI) fails when the source and the
build do not match. After a change to `src/`, run `make studio` and commit
the source and the build together. Two branches that both change the source
conflict in the hashed file names of the build. Merge the source first, then
build once.

## The vendored CALM source

`third_party/finos-calm/` holds the source of the CALM diagram and the CALM
type definitions, unchanged, from the commit in its `UPSTREAM.md`. Studio
imports them through aliases (`vite.config.ts`, `tsconfig.json`), so nothing
in that directory is built on its own. To move to another commit:

```bash
studio/scripts/update-calm.sh <commit>
```

It downloads the archive of the commit, keeps the same files, and rewrites
`UPSTREAM.md` with the commit and the hashes. Review the diff, then run
`make studio` and `make studio-check`. The licence notice of the build
names the commit.

## Licence notice

The build carries `pkg/studio/web/licenses.txt`: the licence text of every
package in the bundle, of the vendored CALM source with its `NOTICE`, and of
the styles. `vite.config.ts` writes it at each build.
