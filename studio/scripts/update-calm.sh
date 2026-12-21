#!/usr/bin/env bash
# Refreshes studio/third_party/finos-calm from a pinned commit of
# finos/architecture-as-code and rewrites UPSTREAM.md.
#
#   scripts/update-calm.sh <commit>                 download the archive of the commit
#   CALM_CLONE=/path/to/clone scripts/update-calm.sh <commit>   archive it from a local clone
#
# What is kept: the source of calm-diagram, and the type definitions of
# calm-models (calm-diagram imports only types from it). Tests and
# specifications are left out. Studio imports both from this directory
# through aliases (see vite.config.ts and tsconfig.json), so nothing here is
# built on its own.
set -euo pipefail

commit="${1:?usage: update-calm.sh <commit>}"
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="$here/third_party/finos-calm"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

archive="$work/calm.tar"
if [ -n "${CALM_CLONE:-}" ]; then
  git -C "$CALM_CLONE" archive --format=tar -o "$archive" "$commit" calm-diagram calm-models LICENSE NOTICE
else
  archive="$work/calm.tar.gz"
  curl -fsSL -o "$archive" "https://codeload.github.com/finos/architecture-as-code/tar.gz/$commit"
fi
sha="$(sha256sum "$archive" | cut -d' ' -f1)"

src="$work/src"
mkdir -p "$src"
if [ -n "${CALM_CLONE:-}" ]; then
  tar -xf "$archive" -C "$src"
else
  tar -xzf "$archive" -C "$src" --strip-components=1
fi
full="$(git -C "${CALM_CLONE:-/nonexistent}" rev-parse "$commit" 2>/dev/null || echo "$commit")"
date="$(git -C "${CALM_CLONE:-/nonexistent}" show -s --format=%cI "$commit" 2>/dev/null || echo "see the commit")"

rm -rf "$dest"
mkdir -p "$dest/calm-diagram" "$dest/calm-models/src"
cp -R "$src/calm-diagram/src" "$dest/calm-diagram/src"
cp "$src/calm-diagram/package.json" "$src/calm-diagram/README.md" "$dest/calm-diagram/"
cp -R "$src/calm-models/src/types" "$dest/calm-models/src/types"
cp "$src/LICENSE" "$src/NOTICE" "$dest/"
# Tests and specifications stay upstream.
find "$dest" \( -name '*.spec.ts' -o -name '*.test.ts' -o -name '__tests__' \) -prune -exec rm -rf {} +

tree="$(cd "$dest" && find . -type f ! -name UPSTREAM.md | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -d' ' -f1)"
cat > "$dest/UPSTREAM.md" <<MD
# Upstream of this directory

Source: https://github.com/finos/architecture-as-code (Apache-2.0, see LICENSE and NOTICE)

| | |
|:--|:--|
| Commit | $full |
| Commit date | $date |
| SHA-256 of the archive | $sha |
| SHA-256 of the files kept here | $tree |

Kept: \`calm-diagram/src\` and \`calm-models/src/types\`. Tests are left out.
The files are not edited here. To change the pin, run
\`scripts/update-calm.sh <commit>\` and review the diff.
MD
echo "vendored $full into $dest"
