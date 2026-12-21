#!/usr/bin/env bash
# Builds the CDP programs to WebAssembly for unPOINT (src/dsp/cdp.ts).
# NOT run by the assistant. You need: the Emscripten SDK (emcc on PATH) and the CDP sources (CDP8 / Release 8,
# from https://www.unstablesound.net/cdp.html or the CDP GitHub repository), checked out next to this repo:
#   CDP_SRC=/path/to/CDP8/dev ./scripts/build-cdp.sh
# The result is public/cdp/cdp.js (+ cdp.wasm). CDP's programs are separate executables: this script builds ONE
# combined program whose main() dispatches on the first word (group), so callMain(['modify','speed','1',...]) works.
# Expect to patch: file-system calls, sndfile (use CDP's own bundled sfsys or libsndfile built with emcc), and any
# console prompts. See wasm/cdp/NOTES.md.
set -euo pipefail
: "${CDP_SRC:?set CDP_SRC to the CDP source folder}"
command -v emcc >/dev/null || { echo "emcc not found: install and activate the Emscripten SDK first"; exit 1; }
OUT="$(cd "$(dirname "$0")/.." && pwd)/public/cdp"
mkdir -p "$OUT"
SRCS=$(find "$CDP_SRC" -name '*.c' ! -name '*test*' | tr '\n' ' ')
emcc $SRCS wasm/cdp/dispatch.c -O2 \
  -I"$CDP_SRC/include" \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker \
  -s EXPORTED_RUNTIME_METHODS='["FS","callMain"]' -s INVOKE_RUN=0 -s ALLOW_MEMORY_GROWTH=1 -s FORCE_FILESYSTEM=1 \
  -o "$OUT/cdp.js"
echo "built $OUT/cdp.js and cdp.wasm"
