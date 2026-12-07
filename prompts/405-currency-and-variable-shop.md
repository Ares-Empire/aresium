# Brief 405: foreign-currency payments out of the euro totals (T892), a variable shop is no fixed cost (T883)

Two small engine fixes for Aresium 1.1, in this repo only (`src/engine`). Build both on one branch, one commit each,
each with tests, then push and open one PR. Do not merge. Lead: mac-going-public. Model: gpt-6.2-sol (high effort),
chosen for well-scoped engine logic with tests.

Read `AGENTS.md` first. The iPhone app runs this engine as a bundle (`~/empire-ios/scripts/aresium-engine.sh` copies
`dist/aresium-engine.js` into the app and the app commits it). **Do not change `~/empire-ios`**; read it only where this
brief says. The bundle update into the app is a later, separate step.

## 1. T892: a payment in another currency is added to the euro totals as if it were euros

The bug: the dashboard sums every transaction's `amount` as euros. Only receipts and PayPal's currency conversions check
the currency (`src/engine/paypal.ts` replaces a foreign PayPal purchase with its euro leg). So
- a bank payment in another currency (for example a CAMT entry with `Ccy="GBP"`, or any reader row whose currency is
  not EUR) is counted as that many euros;
- a PayPal purchase in a foreign currency with **no** euro conversion row is also counted at its foreign amount; today it
  only produces a console warning (`unmatchedPaypalConversions`, `src/data/queries.ts`).

What it should do: a payment whose amount is not in euros after PayPal's folding counts **on no side**: not in spending,
income, any category's total, the month's result, averages, fixed costs or regular income, and it is not offered for
paybacks (already so: `paybackEligible`). It must not disappear from the data: the dashboard still lists it with its
own amount and currency and a clear marker that it was left out for its currency, so the app can later show it under
"Not counted" (the app's `Aresium/Aresium/Model/NotCounted.swift` shows what that page lists today; read it to pick a
shape the app can use, do not change it). Choose the field name and shape to fit the dashboard's existing types,
document it on the type, and keep every existing field's meaning.
- Receipts are unchanged: a cash receipt in another currency already arrives with its euro amount from the app.
- A payment's currency missing means EUR, as today.
- Check whether `src/engine/balances.ts` mixes currencies in one balance. Fix it only if it's small and clearly in
  scope; otherwise report it in the PR and leave it.

Tests: a bank file (CAMT and one CSV profile with a currency column) with one GBP payment among euro payments leaves
the euro totals, the category totals, the month's result and the fixed costs as without that payment, and the
dashboard still lists the GBP payment with its marker. A PayPal foreign purchase without a euro leg does the same, and
one with a euro leg is still counted at its euro amount (existing tests keep passing).

## 2. T883: the fixed-cost finder counts a variable card shop as quarterly

Repro: the App Review sample, `~/empire-ios/docs/app-review/aresium-tour-bank.csv` (read only; it is with Apple's
review and must not change). "Fiktiv Laden" is a made-up card shop bought from every month on the 24th, a different
amount each time (EUR 5 to 42). Overview's fixed costs list it as **quarterly EUR 5.23 (+EUR 1.74/month)**, so the
fixed total reads EUR 948 instead of the EUR 946 the app's tour states.

Find out exactly why the finder (`src/engine/fixed-costs.ts`) builds a quarterly series out of this shop's payments,
then fix the rule, not the sample. Keep real fixed costs that come from a shop which also has variable purchases (for
example a yearly membership paid at a shop one also buys from); if `src/engine/fixed-costs.test.ts` doesn't cover that
case yet, add a test for it before changing the rule. Say in the PR what the rule was, what it is now, and which
real-world pattern could still be found or missed.

Tests: the sample's fixed costs no longer include Fiktiv Laden and total EUR 946 (or state the exact reason if another
figure is right); the existing fixed-cost tests pass unchanged.

## Checks and limits

- Before running the full suite, check that no `xcodebuild test` is running and the load average is under 20
  (`uptime`); the Mac is shared. Run `npm test` and `npm run engine` (the bundle must still build) and the type check if
  the repo has one. Report results with counts.
- Compare the engine's output on every fixture source in the repo before and after (fixed costs, monthly totals): list
  any change and why; there should be none outside these two fixes.
- Keep it small. If either fix needs a larger change than described (for example a new concept across many files),
  stop and report instead of building it.
- No personal data in code, tests or the PR (this repo is public): made-up names and amounts only.
- Commit trailers: name the model (gpt-6.2-sol). PR title: "Engine: foreign-currency payments on no side (T892), variable
  shop no fixed cost (T883)". In the PR body: what changed, the new dashboard field, tests run, fixture comparison, and
  the balances finding.
