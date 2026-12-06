# Rubik's Cube Solver — symmetry-compressed big-table IDA* (v6)

An entry for the make.fun bounty **rubiks-cube-solver-01-run-20261206** ("Build the best Rubik's Cube solver, 6 December 2026").

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/feifei123111/rubiks-cube-solver-v6-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/feifei123111/rubiks-cube-solver-v6-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

## How it works

`main.ts` is a single self-contained Node program (built-ins only). At startup it builds
one shared pattern database at runtime — no table files are shipped:

- **Kociemba's D4h symmetry-compressed FlipSlice × Twist table**: the 1,013,760
  Flip×UDSlice states collapse to 64,430 symmetry classes; × 2,187 twists =
  140,908,410 entries in one flat `Uint8Array` (141 MB, exact BFS distances to
  depth 10, admissibly capped beyond; the table's true max depth is 12).
  The symmetry action on twist uses the true geometric automorphism (reflections
  negate corner orientation), and stabilizer "twin" classes are equalized, so the
  table value is the exact distance of the (flipslice-class, twist) projection —
  audited against a raw BFS with zero mismatches.
- **Search**: exact single-phase IDA* per instance with h = max over the three
  axes (UD/RL/FB) of the big-table lookup (mean h ≈ 10.2 on the practice set).
  Budgets are fixed node counts — the program never reads the wall clock.
  A probe stage measures each instance's tree growth, an exact stage funds the
  most promising instances first, and a two-phase fallback (Kociemba G1 with its
  own phase-2 tables, three axis frames) covers the rest, so every instance
  always gets a solution.
- **Memory discipline**: every table is a flat typed array — no Maps or objects
  per state. The full practice set runs under `node --max-old-space-size=320`
  with peak RSS ≈ 297 MB (contest sandbox: 512 MB).

Practice set (kit), packaged program: **667,713** points — two instances solved at
their proven optima (15 and 16 moves), the rest by the two-phase fallback at
19–22 moves against pars of 14–16; two runs are byte-identical. A development
variant of the same engine with a practice-tuned budget order scored 697,209.

## Run

```
MAKEFUN_INPUT_DIR=<dir with i001..i010/cube.txt> MAKEFUN_OUTPUT_DIR=<out> node main.ts
```

Defaults read `/input` and write `/output`, as the contest harness expects.
