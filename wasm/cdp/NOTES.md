# CDP → WebAssembly (Tier C)

Status: **scaffold only.** The loader (`src/dsp/cdp.ts`) and build script (`scripts/build-cdp.sh`) exist; the
build has never been run, because the project rule is that the assistant does not compile or run anything.

What you need to do once:
1. Install the Emscripten SDK and activate it.
2. Get the CDP sources (Release 8) and set `CDP_SRC`.
3. Write `wasm/cdp/dispatch.c`: a `main(argc, argv)` that reads `argv[1]` (the group: modify, distort, blur, …) and
   calls the matching CDP program's entry point with the rest of the arguments. CDP programs are separate
   executables, so each needs its `main` renamed (e.g. `modify_main`) to avoid clashes.
4. Run `./scripts/build-cdp.sh`. Fix compile errors (CDP expects its own sound-file layer; use `-s FORCE_FILESYSTEM=1`).
5. Verify each row of `CDP_PROGRAMS` against the real command lines, then add more rows.

Licence: CDP is LGPL; shipping the wasm means shipping its source and notices. Add it to the Credits screen.
