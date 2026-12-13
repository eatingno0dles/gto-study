# GTO Study

A poker game-theory study site for No-Limit Hold'em: a ground-up course, a practice trainer and a solver.
It is a personal, non-commercial project. Everything runs in the browser; progress is saved on the device.

**Live site:** https://eatingno0dles.github.io/gto-study/ — every push to `main` that passes CI is published there.

## Status

| Part | State |
|---|---|
| Study course, modules 0–14 | Written, with interactive widgets and quizzes (modules 7–13 use solved preflop ranges, flops, turns and rivers; 14 uses push/fold solved for it and ICM) |
| Preflop trainer | Live: table view, EV grading, explanations |
| Preflop solver browser | Live: GTOpen solutions, no rake and 5% rake |
| Postflop browser | Live: nine spots × 80 solved flops on Cloudflare R2; rivers solved in the browser (WebAssembly) |
| Postflop trainer | Live: single flop or turn decisions, or full hands from flop to river against the solver, graded by solver frequency |
| Custom sizes | Turns re-solved in the browser with your sizes; exact flops with your sizes solved on request (GitHub runner, via `engine/solve-request`) |
| Custom solver | Build a spot: your own ranges, pot, stacks, board and sizes; turns and rivers solved in the browser, flops on request |

The first format covered is 6-max cash at 100 big blinds.

## Run it

```sh
npm install
npm run wasm       # river solver: builds engine/river-wasm into public/wasm (needs Rust, the
                   # wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130); without it the
                   # site works but says the river solver is unavailable
npm run dev        # local site
npm test           # unit tests (the river solver test is skipped if the WASM is not built)
npm run typecheck
npm run build      # static bundle in dist/
```

## Layout

- `src/poker/` — cards, hand evaluator, equity, ranges, betting math, toy-game solvers (all unit-tested)
- `src/study/` — the course: `curriculum.ts` lists the modules, `modules/` holds one file per lesson
- `src/quiz/` — question types, the practice and gate-quiz components
- `src/ui/`, `src/pages/`, `src/lib/` — shared components, pages, routing and saved progress
- `engine/` — Rust solver work (see `engine/README.md`)

## Licence

AGPL-3.0-or-later. The postflop solver this site builds on,
[b-inary/postflop-solver](https://github.com/b-inary/postflop-solver), is AGPL, so the site's source is public
under the same licence.
