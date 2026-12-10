# 426b: PayPal coverage, account balances, and monthly reconciliation

Status: building (2026-12-10)  
Branch: `codex/426b-accounts-engine` · Worktree: `../aresium-426b-accounts-engine` · Model: `gpt-6.2-sol`, effort `high` (settled contract, with a full review after the build)  
Review: full review (both families), run by the lead

## Goal

From the same admitted bookings, calculate the phone’s Result and independently calculate its booked EUR account movements. Explain the difference to the cent. Show an absolute balance only where there is sufficient evidence for it.

## Read first

- [AGENTS.md](../AGENTS.md), [architecture](../docs/ARCHITECTURE.md), [balance check](../docs/BALANCE-CHECK.md), and the [council record](../../empire-ios/docs/reviews/2026-12-10-aresium-leave-out-accounts.md), especially items 1, 4, and 7–10.
- [Engine input](../src/engine/source.ts), [dashboard](../src/engine/dashboard.ts), [dashboard accumulator](../src/data/dashboard.ts), [balances](../src/engine/balances.ts), [sorting](../src/engine/sorting/sort.ts), [transfers](../src/engine/sorting/transfers.ts), [PayPal folding](../src/engine/paypal.ts), [paybacks](../src/engine/paybacks.ts), [receipt counting](../src/engine/receipts/count.ts), and [fixed costs and averages](../src/engine/fixed-costs.ts).

Do not start reviews or other agents; the lead runs them; stay within the two repos named (`empire-ios` and `aresium`). This package changes `aresium` only.

## Build

1. **Share the PayPal rule.** Refactor the existing transfer coverage helper so `ownTransfers`, `sortPayments`, the phone dashboard source, and the top-up indicator use the same test. Use the union of included PayPal import spans. Apply the existing settlement allowance to each span separately. Do not bridge an uncovered interval by taking the earliest and latest rows across files. With explicit empty coverage, a bank debit cannot qualify as a PayPal top-up through that rule.

   Re-decide PayPal-rule bank debits when computing the numbers. An uncovered debit whose only transfer evidence was PayPal coverage returns to spending, using Not sorted if it has no ordinary category. Preserve hand-set and other protected categories, and preserve independently supported transfers. Reuse the same rule with all stored rows and included spans when sorting. Report rows whose computed category differs from storage, even if they are visible as ordinary expenses. Set the top-up display marker from the effective calculation. Keep original bank and PayPal funding legs in the booked account projection.

2. **Use one cutoff and keep omitted months visible.** Apply `today` inclusively before live conversion folding, receipt and Cash calculation, payback subtraction, period totals, and account movement. A future leg cannot change today’s Result or a balance typed today. Payment-free months covered only by left-out imports still get month keys and `coverage: "leftOut"`. They earn no bar and no month in the average denominator. Preserve independent receipt or Cash amounts in such a month, with its import coverage status visible. An included import covering the month makes it normal, even if it supplies only already-known bookings. Review and widget consumers must be able to skip left-out-only months as default periods.

   Expected inactive payback endpoints are suspensions, including a stored endpoint outside the live cutoff or one made ineligible by computation-time category change. They apply no live adjustment and do not enter `paybacksIgnored`. A genuinely missing endpoint or invalid link remains an error. Reuse the validator in an all-included mode for proposed writes and restore, without the live date cutoff, so suspension cannot conceal an invalid backup.

3. **Build the Accounts projection.** Add a pure engine module and extend `balances.ts` for reliable daily closing evidence. Key by stable account ID and look at each booking’s currency. Sum raw admitted EUR bookings for movement, including PayPal funding, transfers, savings and investing, and original EUR conversion legs. Wallet cash, a brokerage’s cash account, and a savings account can participate. Security holdings and market valuation are outside the projection.

   Use bank observations or the typed end-of-day amount. To advance from day `D`, add booked movement after `D`. To go back from `D`, subtract bookings after the target day through `D`. Reliable bank observations establish their own segments. A conflicting bank closing, uncertain same-day order, or known gap breaks reconstruction. Neither direction can cross an unresolved break, and no balance may be inferred before the account’s first included EUR booking. An independent reliable closing can support the segment on its side of a break. Do not promote the existing stored-order fallback to a proven closing. Keep movement known from imported rows even when the absolute amount is unknown.

   The latest total and absolute chart use comparable dates and the same roster of accounts with included EUR bookings. Return an unknown total when any listed account is unknown, with `knownCount` and `accountCount`. Also return the cumulative change points needed for the chart to show movement through periods with insufficient absolute evidence. Stop at the cutoff and distinguish dated evidence from carried values. Retain the known limit from the record for gaps never recorded.

4. **Reconcile from actual contributions.** Use integer EUR cents and the same signed contribution used by Result. Compute and assert, per month:

   ```text
   bookedChange = result + savingsAndInvesting + ownTransfers
                + paybackAdjustment + receiptAndCashEntries
                + coveredCash + paypalFoldingTiming
   ```

   The signs describe what must be added to Result to get back to the booked change. Compute each adjustment where the rule changes the amount or date. For example, an unjoined €30 card receipt adds €30 to expense and produces a `+3000` receipt adjustment that month. When a cash receipt replaces part of an included withdrawal, trace the receipt and covered withdrawal separately. Their contributions can cancel. Do not derive the last line from the unexplained difference. Raise a data error if the independently summed equation misses by even one cent.

   Use normalized transfer rows for Savings & investing and Own transfers. Add admitted PayPal funding to the latter as a transfer-only row. When folding substitutes a euro conversion leg onto a different date, attribute the change in period in `paypalFoldingTiming`. An identified FX set split across admission or the cutoff cannot turn the surviving conversion leg into a purchase, income, or a second transfer. Preserve its booked movement and attribute the actual normalization difference. Do not infer a conversion relationship from amount alone. Return Own transfers as signed net plus gross out and in, and supply its Not counted drill-down rows. The gross Not counted figure has its own field. Extra category tags add no amounts to the reconciliation.

## Settled: do not re-open

- **Record items 1 and 2.** One PayPal coverage rule for sort and computation. Preserve hand choices. All-stored context provides structural evidence; it never admits a booking.
- **Items 4 and 7.** Omitted-only coverage has an explicit month state. `today` is inclusive and applies to Result, balances, and reconciliation.
- **Item 8.** Every difference is attributed. Own transfers shows signed net and gross sides. The display name for the attributed sum belongs to the screen design.
- **Items 9 and 10 and the known limit.** EUR by booking currency, one unknown balance state, and a dated typed booked balance. The app defaults the edit date to today. No extrapolation across known breaks. Missing history that leaves no record cannot be detected.

## Out of scope

Swift, store migration, screen design, web UI, deployment, and bank parser changes. Keep the existing engine behavior for callers without the optional phone context. Preserve payment and external IDs.

## API

Additive JSON to the existing `buildDashboardSource` → `buildDashboard` path, with DTOs exported for the app. No HTTP endpoint.

- `transactions` contains admitted `SourcePayment` values, including stable `accountId`, original `amount`, `currency`, `date`, new `categorySource`, and existing links and raw fields. `SourceCategory.id` is the stable category ID. `today` is the inclusive date. A receipt linked to a left-out booking is absent from `receipts`; ordinary joined receipts and `paidFrom` keep their IDs.
- Optional `phoneLedger` contains `importSpans: {accountId, source, firstDay, lastDay, isIncluded}[]`, `excludedPaymentIds: string[]`, `transferContext: (TransferPayment & {id: string, paysBack?: PaymentLink[]})[]`, and `accounts: {id, typedBalance?}[]`. Dates are ISO days and spans are inclusive. `source` is `bank` or `paypal`. `typedBalance` is `{day, cents, currency: "EUR"}`. Use `transferContext` for evidence only, including recognized FX relationships. Send an omitted payer’s stored `paysBack` links here so the live dashboard can report suspensions and link errors. Also accept `balanceObservations: {accountId, paymentId, day, cents}[]` and `balanceBreaks: {accountId, firstDay, lastDay, reason}[]` inside `phoneLedger`. Break reasons are `leftOutBooking`, `deletedBooking`, and `leftOutBalance`. Observations name their admitted booking. Optional genuine `statementOrder` may accompany transactions.
- The sort options and shared coverage helper accept optional `phoneCoverage: {today, importSpans}`. Existing callers without it keep their legacy coverage. Expose `validatePaybackLinks(input)` using the existing diagnostics and the shared engine rules. The caller supplies all stored transactions, all live spans as included, and an empty `excludedPaymentIds`. Validation examines the full ledger without live-period clipping.
- `overview.barMonthKeys` gives the months eligible for bars and averages. Look up their amounts in `byMonth` by key. The overview arrays still follow the full `months` array.
- Phone dashboard output adds `Month.coverage: "leftOut" | "normal"`, `categoryChangedPaymentIds: string[]`, `suspendedPaybacks: {from, to}[]`, and `accounts`. Keep `paybacksIgnored` for actual errors. `accounts.latest` and `accounts.months[monthKey]` each give `asOf`, `knownCount`, `accountCount`, `totalCents: number | null`, and rows `{accountId, balanceCents, changeCents, source, sourceDay}`. `source` is `bank`, `typed`, or `null`. Monthly rows use the selected period’s movement. Latest rows use the latest point’s month. Each month also gives nullable `openingCents`, cumulative `changeSinceStartCents`, the signed cents in the equation, and gross out/in cents for Savings & investing and Own transfers. Return the admitted transfer drill-down rows by month with payment and account IDs and a transfer-only flag for supplemental funding rows. Use nullable points for the absolute chart and the cumulative movement points for its fallback. Accounts months extend through `today` independently of the Result month list. The chart also samples break and typed-anchor days within the projected history. `accounts.error` is either `{code: "missingAccountId", paymentId}` or `{code: "reconciliationMismatch", monthKey}`. Either error clears `accounts.months`, `absolutePoints`, `changePoints` and `transfersByMonth`. The `accounts.latest` date remains, with empty rows, zero counts and a null total. The dashboard still returns Result. On `reconciliationMismatch`, the source keeps its independently derived `balanceByDay`, `openingBalance` and `balanceUncertainDays`. The dashboard still publishes the daily and end-of-month balances derived from those bookings and anchors, along with `balanceUncertainDays`.

## Done when

- `npm run typecheck`, `npm test`, and `npm run engine` pass. Exercise the exported JSON contract in the standalone bundle test. Add exact-cent cases in `transfers.test.ts`, `source.test.ts`, `balances.test.ts`, `paybacks.test.ts`, `receipt-dashboard.test.ts`, `currency-dashboard.test.ts`, `fixed-costs.test.ts`, and a focused Accounts suite.
- Pin a €62 bank debit, its €62 PayPal purchase and its funding leg. Both included and PayPal left out each give €62 of spending, from the appropriate row. Cover a left-out middle file, a never-imported period, overlapping included spans, the settlement edge, explicit empty coverage, a hand-set category, and an independently supported transfer. Assert that sort and dashboard agree about the PayPal rule and that the helper’s category-change metadata reaches the JSON.
- Test a middle and an edge month with only omitted coverage, an included duplicate-only covering span, an independent cash entry in an omitted-coverage month, and the average numerator and denominator. Pin a booking and a conversion leg one day after `today`. Neither can contribute to today’s live amounts. Pin a same-day booking on a typed anchor and prove it is added zero additional times.
- Test same-day closing ambiguity, disagreeing observations, mixed currencies, excluded balance provenance on a shared payment, a deleted month inside typed history, a date before an account’s first booking, and two accounts with different start dates. Assert the exact `knownCount`, gaps, chart points, and both forward and backward reconstruction. Link a separate bank closing on the other side of a gap and show it can support that segment.
- Assert every month’s cent identity for the account fixtures. Include a sale month, matching and one-sided transfers, cross-month PayPal/FX including a split set, cash receipt coverage, a provisional receipt booked in a different month, manual cash in and out, and cross-month paybacks both enabled and disabled. A dormant link changes no live amount, while a dangling or overallocated link fails validation. Inject a one-cent contribution error and prove the reconciliation rejects it.
- Run an all-included comparison against current engine fixtures and complete made-up sample dashboards. Compare existing fields individually. List every intended delta and its triggering fixture. Expected classes are a PayPal debit in an uncovered period, associated category/list/total and dependent changes, the inclusive cutoff and its dependent changes, and corrected phone balance coverage and uncertainty. New output fields are additive. A fixture with all imports included cannot acquire `leftOut` month coverage. Investigate any extra differences without widening the comparison. Run the legacy input path against the same baselines and require unchanged legacy output.

## Final message

As in [AGENTS.md](../AGENTS.md). Include exact command summaries, the all-included comparison with each intended difference, the bundle contract handed to 426c, and any unresolved balance or attribution case.
