# Brief 427: the fixed-cost finder's evidence rule (T899): anchors establish a series, combined bookings only extend it

One engine change for Aresium's first update after 1.0, in this repo only (`src/engine`). One branch
`codex/427-fixed-cost-evidence`, push, open one PR. Do not merge. Lead: mac-going-public. Model: gpt-6.2-sol, high effort
(well-scoped engine logic with a ready case table; the design itself came from a separate design pass).

Read `AGENTS.md` first. **Do not change `~/empire-ios`** (the app takes the engine as a bundle in a later step).

## Why

One defect came back three times: one-off purchases complete a "fixed cost" series through the combined-booking
inference in `splitCombined` (`src/engine/fixed-costs.ts`). T883 (quarterly), the PR 6 review (monthly) and the PR 6
fix check (a dropped half-yearly/yearly candidate lending slots, now a known limit) each closed one path. A design pass
(Claude Fable, read only, 2026-12-10) found the common cause: a slot filled from a larger booking counts as evidence
exactly like a standalone payment, because the final cadence test runs on anchors plus carried slots together
(`fixed-costs.ts:279-280`). The guard at `:267` requires three anchors but never asks whether they show the cadence by
themselves; the recurring-extra path (`:240-259`) still runs with two anchors (`:214`) and trusts a long-cadence
candidate that needs only two payments (`:131`) and is vetoed later in another function (`:352-357`). Its probe found a
fourth path that passes every current guard (cases P4m/P4q below). Line numbers are from `origin/main` today; re-find them.

Harm model: a false fixed cost silently inflates "fixed costs per month" and the average; a missed real one is visible
and less harmful. Prefer missing a borderline case over inventing one.

## Step 1 (before building): try to break the rule

Read the rule below and spend a short, bounded effort (probes on made-up rows, no repo edits) looking for (a) a false
fixed cost that still passes it, or (b) a real fixed cost from the table that it newly drops. If you find a real break,
STOP, report the case and your proposed change, and wait. If not, say so in one line and build.

## The rule

- **Anchor:** a whole booking at its full counted amount (never a remainder or a share), in one amount run
  (`amountSeries` + `mergePriceSteps`, unchanged).
- **Establishing (monthly and quarterly):** a series that takes any carried slot needs three consecutive anchors that
  pass `cadenceFor` for that cadence by themselves (both gaps one or two intervals, at least one exactly one interval,
  all three on the usual day ±5).
- **Combined bookings never establish a series.** Once established, they may fill empty in-phase slots as today, and
  the full timeline must still pass `cadenceFor`.
- **Trailing slots:** at most one general-carry slot after the last anchor.
- **Cadence interaction:** a half-yearly or yearly candidate may lend slots only to an established base; its
  reservation of its own bookings is unchanged. A dropped candidate's lent slots stay as ordinary fills: they may change
  `count`, never whether a series exists or its amount.
- **Unchanged:** remainder series (a fee inside a booking) and the clean-span veto.

The design pass's sketch (in `splitCombined`, after `const c = CADENCES[cadence];`; and in the general carry loop after
its `continue`); make it correct and readable rather than copying it:

```ts
if (!seed.some((_, i) => i + 2 < seed.length
  && cadenceFor(seed.slice(i, i + 3).map((p) => p.date)) === cadence))
  continue;
let trailing = 0;
// general carry loop:
if (p.date > seed.at(-1)!.date && trailing++ >= 1) continue;
```

The `seed.length >= 3` test then becomes redundant; remove it and rewrite the comment above the guard.

## Cases (each one a test in `src/engine/fixed-costs.test.ts`; made-up merchants only)

| # | Rows | Expected |
|---|---|---|
| R1 | Rent 4 × €800 monthly | monthly ×4 |
| R2 | Streaming 3 × €9.99, then 3 × €13.99 | monthly ×6 at €13.99 |
| R3 | Quarterly insurance 3 × €120 | quarterly ×3 |
| R4 | Yearly insurance 2 × €498.96 | yearly ×2 |
| R5 | Gym 3 × €40 + one €100 combined booking | monthly ×4 at €40 |
| R6 | Gym with a fee inside two €100 bookings | monthly ×9 + half-yearly €60 |
| R7 | Three consecutive monthly anchors, then one combined booking fills the next slot | found, positive for the new guard |
| F1 | The T883 fixture | none |
| F2 | The monthly twin from the PR 6 review | none |
| F3 | €5 on 15 Jan and 15 Apr, €40 on 15 Jul and 15 Jan, €200 on 2 Sep | none (today: quarterly ×4) |
| P4m | Small €6.67/€5.23/€6.00 on the 24th of Mar, Apr, Jul + larger ones in May, Jun | none (today: monthly ×5) |
| P4q | Small ones Feb/May 2025 and Feb 2026 + larger ones Aug/Nov | none (today: quarterly ×5) |
| E1 | 3 × €9.99 Jan–Mar, then €35 on 1 Apr, €60 on 3 May, newest row 20 May | ×4, ended (today: ×5 running) |

Keep every existing fixed-cost test green. Accepted limits that stay (write them down, don't fix): three standalone
similar purchases at the cadence (indistinguishable from a real fee without merchant knowledge; the €3 tolerance floor
at `:159` is a separate decision); two similar purchases half a year or a year apart (a real insurance must show after
two payments, an existing test pins it); two at one price then two at another (price-step test); a real fee paid twice
standalone and once combined waits for a third standalone; a paused series without three consecutive anchors is missed;
a dropped long candidate may add one slot to an established series (count only, one extra "running" period at most).

## Also

- `docs/API-DATA.md`: replace the finder's known-limits lines from PR 6 with the list above (find where PR 6 wrote them;
  `:177` area holds the currency ones).
- Re-run the PR 6 comparison over the same inputs (engine fixtures, `eval/files/cases`, generated samples, the App
  Review CSV): report every fixed-cost entry that changes, with before/after. Expect few or none.
- **Shared Mac:** before `npm test` or the comparison, check no `xcodebuild test` is running and the 1-minute load is
  below 20; wait otherwise.

## Done when

`npm test`, `npm run typecheck` and `npm run engine` pass; the 13 cases are tests; the comparison report is in the PR
body; the branch is pushed and one PR is open. No `Co-Authored-By` or model trailers.

## Final message

Step 1's result, files changed, the exact test summary lines, the comparison's changes, anything doubtful.
