#!/usr/bin/env bash
# Fetch the pinned GTOpen commit (Apache-2.0) into $1 (default: ./gtopen) as a shallow,
# sparse checkout: GTOpen's repository is ~1.1 GB, mostly research data the build does
# not need. The one research file the solver crate embeds at compile time is kept.
# Then copy gto-study's dumper into GTOpen's examples folder (nothing else is changed).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="${1:-gtopen}"
sha="$(tr -d '[:space:]' < "$here/GTOPEN_COMMIT")"
if [ ! -d "$dest/.git" ]; then
  git init -q "$dest"
  git -C "$dest" remote add origin https://github.com/MatthewPDingle/GTOpen.git
fi
git -C "$dest" config core.sparseCheckout true
git -C "$dest" sparse-checkout set --no-cone '/*' '!/research/' '!/web/research/' '!/tools/research/' \
  '!/docs/screenshots/' '/research/preflop-evolution/behavior/pass3/evidence-metadata.json'
git -C "$dest" fetch -q --depth 1 --filter=blob:none origin "$sha"
git -C "$dest" checkout -q --force "$sha"
test "$(git -C "$dest" rev-parse HEAD)" = "$sha"
cp "$here/dump/gtostudy_dump.rs" "$dest/crates/solver/examples/gtostudy_dump.rs"
echo "GTOpen $sha in $dest ($(du -sh "$dest" | cut -f1))"
