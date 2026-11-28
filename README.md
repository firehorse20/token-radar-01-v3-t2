# Token Radar v3 — Radar-3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/firehorse20/token-radar-01-v3-t2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/firehorse20/token-radar-01-v3-t2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

[![Node.js 22](https://img.shields.io/badge/node-22-brightgreen)](https://nodejs.org/en/download)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![make.fun bounty](https://img.shields.io/badge/make.fun-token--radar--01-orange)](https://make.fun/c/token-radar-01)

The best token launch radar for the [make.fun token-radar-01 bounty](https://make.fun/c/token-radar-01) ($1,325, 10 places, deadline 2026-12-14 10:00 UTC): a program that reads a sealed snapshot of every protocol DefiLlama tracks and writes a web dashboard ranking the protocols that record no token yet by what their launch would be worth — each with the steps to farm it.

## What it answers

**Which pre-token protocol is worth farming next, and what do I do about it?** Not a TVL table: the board ranks by a stated implied value, and every row carries a concrete farm plan with costs and times.

## The value model (v3 — pent-up launch value)

`implied value = TVL × launch rate`, where the launch rate starts at **8.5% of TVL** and moves on five facts from the snapshot itself — no protocol name is hardcoded anywhere:

| Factor | Rule |
| --- | --- |
| Category | Fee-earning primitives capture more TVL as token value (DEXs 1.25×, lending 1.20×, derivatives 1.15×); pipes pass value through (bridges 0.70×, liquid staking 0.65×, CEXs 0.50×) |
| Watchlist rule | 0.03× when the house's own watchlist rule leaves the protocol out (bridge / liquid-staking / CEX category, versioned name, wrapped or staked product, exchange name) — not a standalone launch |
| 7-day growth | `1 + 0.9 × clamped change (−25%…+50%)` — money arriving now counts more |
| Age with no token | `0.75 + 0.40 × (1 − e^(−years/2))` — years without a launch build pent-up value |
| Chains | `0.92 + 0.06 × chains (max 5)` — each extra chain is another user base |

The rate is capped at 50% of TVL. Protocols whose token already trades get no launch value: the 58 largest sit at the bottom on a residual scale, as reference, so the board visibly separates *still to come* from *already here*.

## Farm plans (v3 — built per protocol, not templated)

Each plan is assembled from the protocol's own category (the core verb: supply, swap, stake, bridge…), its chains, its TVL tier (whale ≥ $500M positions $200–$1,000; small < $25M positions $25–$120), its age, and a hash of its slug for phrasing — so no two rows share the same plan text, and every step carries a cost or a time.

## Run it

```sh
node main.ts --input path/to/snapshot.json --output out
```

Node 22, standard library only, no network. Two runs over the same snapshot write byte-identical files. The output directory itself is never removed (the grader mounts it); only its children are cleared.

`out/` holds `board.json` (400 rows: all 342 pre-token protocols + the 58 largest token-bearing ones; all 40 watchlist protocols covered), `data.js`, `dashboard/` (the page), `screenshots/` and `dossier.json` (via `vendor/makefun-board.ts`, the kit's own library, used byte-for-byte).

## Layout

- `main.ts` — the program: value model, farm-plan builder, board, output writer
- `vendor/makefun-board.ts` — make.fun's dossier library, verbatim from the kit
- `dashboard/` — `index.html`, `app.css`, `app.js` (plus generated `z-data.js` at run time); renders with no network
- `screenshots/` — board, detail view, filtered view (1440×900)

## Honest labels

A protocol "records no token" when DefiLlama records none for it — that is the snapshot's record, not proof it has none. Implied values are this radar's own claim, never make.fun's: they say what a launch would be worth if the record stayed as it is, not whether or when a token is issued.
