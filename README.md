# GTO Study

A poker game-theory study site for No-Limit Hold'em: a ground-up course, a practice trainer and a solver.
It is a personal, non-commercial project. Everything runs in the browser; progress is saved on the device.

**Live site:** https://eatingno0dles.github.io/gto-study/ — every push to `main` that passes CI is published there.

## Status

| Part | State |
|---|---|
| Study course, modules 0–6 (foundations) | Written, with interactive widgets and quizzes |
| Study course, modules 7–14 | Planned; they depend on solved ranges and spots |
| Practice trainer | Planned |
| Solver and solution library | Engine under test in `engine/` |

The first format covered is 6-max cash at 100 big blinds.

## Run it

```sh
npm install
npm run dev        # local site
npm test           # unit tests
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
