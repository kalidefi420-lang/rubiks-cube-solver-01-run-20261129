# Rubik's Cube Solver

A Rubik's Cube solver built for the make.fun bounty
**"Build the best Rubik's Cube solver, 29 November 2026"** —
https://make.fun/bounty/rubiks-cube-solver-01-run-20261129
($175, 50 places; ends Tue Dec 2, 2026, 3:30 PM Tehran).

## Method

Herbert Kociemba's two-phase algorithm, written from scratch in
`main.ts` (Node 22, standard library only, no dependencies, no network):

- Cubie-level cube model with Kociemba coordinates (corner twist, edge
  flip, slice, and the phase-2 permutation coordinates).
- Move tables and pruning tables generated at startup — nothing
  precomputed is shipped, so the whole repository stays well under the
  1 MiB cap.
- Iterative-deepening depth-first search: phase 1 into the subgroup
  `<U, D, R2, F2, L2, B2>`, phase 2 inside it, budgeted by counted
  nodes only (25M per cube) — never by the clock, so two runs write
  identical bytes.

## Usage

```sh
MAKEFUN_INPUT_DIR=<set dir> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet strings, Kociemba order
U R F D L B) and writes `/output/<id>/solution.txt`, a
whitespace-separated move string in the half-turn metric.

## Practice-set result (official kit scorer)

- **662,198** — all 10 cubes solved, mean 19.5 moves, ~11 s for the
  whole set (limit 60 s), two runs byte-identical.
- House baseline (two-phase 1.0.0): 564,967, mean 21.8 moves.
