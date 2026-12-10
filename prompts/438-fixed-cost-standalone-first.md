# Brief 438: the fixed-cost finder finds series in whole bookings first; combined bookings only add to them

One engine change, in this repo only (`src/engine/fixed-costs.ts` and its tests and docs). Branch
`codex/438-fixed-cost-standalone-first` from main, push, open one PR. Do not merge. Lead: mac-going-public. Model:
gpt-6.2-sol, high effort (the design is settled and precise, and the case table is ready; the risk lies in the
details, which the property test and the review cover). Read `AGENTS.md` first. **Do not change `~/empire-ios`.**

## Why (T899, second design pass)

One defect kept coming back: a combined booking (a slot filled from a larger booking), a remainder, or a slot lent
by a half-yearly or yearly candidate creates, inflates, extends or reshapes a fixed-cost series that the standalone
payments don't support. It came back in T883, the PR 6 review, the PR 6 fix check, brief 427's own probe, and six
confirmed findings in the full review of brief 427's build (aresium PR 19, closed unmerged). A second design pass
(Claude Fable, read only, 2026-12-10) found that the design itself is the cause. Two feedback loops produce every
known case, and each guard so far only moved which bookings stay in play:
1. Inferred slots count as cadence evidence: the full-timeline test runs on anchors plus fills, so fills decide
   whether a series exists and whether it is running.
2. Remainders go back into the amount pool. They cluster with whole bookings into new series or price steps, and they
   change what the clean-span veto sees.

Harm model: a false fixed cost silently inflates "fixed costs per month" and the average; a missed real one is
visible and less harmful. Prefer missing a borderline case over inventing one.

## The rule: decorate the standalone result, never feed back

Replace `splitCombined` (about 110 lines today; the new one should be about 45). Nothing else in the engine changes.

1. **Standalone series.** Run `mergePriceSteps(amountSeries(...))` and `cadenceFor` on whole bookings only. This
   alone decides which series exist, their cadence, anchors and price, and what the clean-span veto sees.
2. **Bases** are the standalone monthly and quarterly series. Go through them in ascending price. A base's eligible
   slots are its empty in-phase slots, from one slot before its first anchor to one slot after its last. A booking
   can take a slot only if it falls on the usual day ±5 and is larger than the base's price at that date.
3. **Loans come first.** A standalone half-yearly or yearly series lends its bookings to one base. It does so only if
   every one of its bookings sits in a distinct eligible slot of that base, and the extras (booking minus base price)
   form one run at the lender's own cadence. The base gains count, and the lender's amount drops to the extra. Each
   lender lends to one base only. Go through lenders sorted by amount, so the result doesn't depend on input order.
4. **Fills.** A whole booking that is in no standalone series can fill an eligible slot of a base. That changes only
   the base's count, and so its last date and running status. The booking's remainder is discarded, and the booking
   stays "irregular" for the veto.
5. **Clause B (keep it).** A lender's extras may join whole bookings that no series took into one half-yearly or yearly
   run: the lender's own run, at its cadence. This keeps the existing test "extras mix separate/combined fees".
6. `fixedCostEntries` and the clean-span veto stay as they are. No full-timeline re-test is needed.

**Not adopted, so write it down as a known limit (clause C):** a run of three or more anchors that fails the cadence
on its own is never established by a lender's bookings repairing its gaps. The existing "repair cadence gaps" test
becomes a known-limit test (it now finds no series, or a shorter one: pin what the rule gives).

**The invariant (make it a property test).** Add a standalone-only helper (no inference at all) to the tests. For
many generated made-up ledgers (one or two merchants, 12 to 24 months, a few amounts, combined bookings, stray
purchases, random order), check:
- The entries are the same set as the helper's, with the same cadence and anchor.
- Each entry's amount is never higher than the helper's, and its count never lower.
- The monthly total exceeds the helper's only when the one trailing slot keeps a base running one more period.
- Shuffling the input order never changes the result.

Seed the generator so the test is deterministic, and keep it fast (a few seconds at most).

## Step 1 (before building): try to break the rule

You are the other model family to the rule's designer, so this is the design's cross-family check. Spend a short,
bounded effort (probes on made-up rows, no repo edits) looking for either of two things: (a) a false or inflated fixed
cost the rule still produces, or (b) a real fixed cost from the table below that it drops beyond the listed limits. If
you find a real break, STOP, report the case and your proposed change, and wait. If not, say so in one line and build.

## Cases

Start from aresium PR 19's case tests (branch `codex/427-fixed-cost-evidence`, `src/engine/fixed-costs.test.ts`;
`git show 4262358:src/engine/fixed-costs.test.ts`): R1–R7, F1–F3, P4m, P4q, E1, P5. Add the review's findings 1–12 as
tests, with their rows taken from the report `~/.local/state/review-verify/261210-085639-aresium-427-fixe/report.md`
(made-up merchants, as there). Expected values, as the design pass measured them in its prototype (€ per month,
running total):

| Case | Expected |
|---|---|
| R1–R4, R7 | as in PR 19 |
| R5 | monthly ×4 at €40 |
| R6 | monthly ×9 at €40 + half-yearly €60 (total €50) |
| F1, F2, F3, P4m, P4q, P5 | none |
| E1 | ×4, ended |
| #1 (gym / small / monthly €60) | 0 / 0 / 0 (the gym shows as ended: a visible miss, accepted) |
| #2 | 40 |
| #3 | 40 in either same-day order |
| #4 | 16.67 (fee at €100: the accepted "two similar bookings half a year apart" limit) |
| #5, #9 | 50 |
| #6 (both), #11, #12 | none |
| #7 | 0 (both series ended) |
| #8 | 20 |
| #10 (half / year / day 30) | 0 / 0 / 0 |

If your build gives a different value for a case, don't change the expectation to match. Stop and report it, unless
it is clearly the rule's result and the prototype was wrong; then explain why in the PR.

Every existing test on main stays green except the "repair cadence gaps" test (clause C, above). If any other test
would have to change, stop and report it.

## Also

- `docs/API-DATA.md`: replace the finder's known-limits lines with the current list. Keep the accepted limits from
  brief 427 that still hold, and add: clause C; #1's gym and #7 shown as ended; #4's fee at €100; fills now touch every
  base they fit (count only).
- Re-run the PR 6 comparison over the same 325 inputs (engine fixtures, `eval/files/cases`, generated samples, the
  App Review CSV; the script PR 19 used). Report every fixed-cost entry that changes against main, with before and
  after values.
- **Shared Mac:** before `npm test` or the comparison, wait until no `xcodebuild test`, `-m unittest` or `pytest` is
  running and the 1-minute load is below 20. Run that check from a script file, never with the patterns on your own
  command line (another session's gate would see your command as a running suite).

## Done when

`npm test`, `npm run typecheck` and `npm run engine` pass; the cases and the property test exist; mutation check: take
out step 4's "count only" (let a fill's remainder back into the pool) once, and the property test or a case must fail;
the comparison is in the PR body; the branch is pushed; one PR is open. No `Co-Authored-By` or model trailers.

## Final message

Step 1's result, files changed, the exact test summary lines, the mutation result, the comparison's changes, anything
doubtful.
