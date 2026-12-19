#!/bin/sh
# Builds the single-threaded WASM module on stable Rust and generates the JS glue.
# Output: river-wasm/pkg/ (ES module, `--target web`; also loadable from Node).
set -eu
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
# WebAssembly SIMD: turn solves are about 30% faster, and every current browser supports it
# (Chrome 91, Firefox 89, Safari 16.4). Set here, not in .cargo/config.toml (that file is a
# machine-specific SDK pin and is not committed).
RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+simd128" cargo build --release -p river-wasm --target wasm32-unknown-unknown
raw=target/wasm32-unknown-unknown/release/river_wasm.wasm
rm -rf river-wasm/pkg
wasm-bindgen --target web --out-dir river-wasm/pkg "$raw"
bg=river-wasm/pkg/river_wasm_bg.wasm
echo "rustc output:            $(wc -c < "$raw") bytes"
echo "after wasm-bindgen:      $(wc -c < "$bg") bytes"
if command -v wasm-opt >/dev/null 2>&1; then
  cp "$bg" river-wasm/pkg/river_wasm_bg.unopt.wasm
  wasm-opt -O3 "$bg" -o "$bg.tmp" && mv "$bg.tmp" "$bg"
  echo "after wasm-opt -O3:      $(wc -c < "$bg") bytes"
  wasm-opt -Oz river-wasm/pkg/river_wasm_bg.unopt.wasm -o river-wasm/pkg/river_wasm_bg.Oz.wasm
  echo "wasm-opt -Oz (for ref):  $(wc -c < river-wasm/pkg/river_wasm_bg.Oz.wasm) bytes"
  echo "gzip -9 of -O3 build:    $(gzip -9 -c "$bg" | wc -c) bytes"
else
  echo "wasm-opt not installed; skipped"
fi
