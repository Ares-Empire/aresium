# Brief 430: a "SHOP* PRODUCT" name joins its shop "SHOP" (name pages, learned choices)

One engine change for Aresium's first update after 1.0, in this repo only. Worktree `~/aresium-430-descriptor-names`,
branch `claude/430-descriptor-names`. Lead: mac-going-public. Builder: a Claude agent on Opus (a small, well-bounded
rule with a case table; the review comes from Codex, the other family). Read `AGENTS.md` first: work only in the
worktree, made-up data only. **Do not change `~/empire-ios`** (the app takes the engine as a bundle in a later step).
Commit on the branch, push it and open one PR against main; do not merge.

## The bug (found on the owner's own data; the names below are made up)

The owner pays a subscription through PayPal and imports both his bank's file and PayPal's. The same shop then shows
under two names, so its page misses payments:

| Row | merchantKey today | identity today |
|---|---|---|
| PayPal export, counterparty `FIKTIVA* CLOUD SUB` (the monthly payments) | `fiktiva* cloud sub` | `fiktiva cloud sub` |
| PayPal export, counterparty `FIKTIVA` (an older payment) | `fiktiva` | `fiktiva` |
| Bank, `PayPal Europe S.a.r.l. et Cie S.C.A`, text `… Ihr Einkauf bei FIKTIVA. CLOUD SUB` | `fiktiva` | `fiktiva` |

The app's name page groups by identity (`shopIdentities`), so "Fiktiva" lists the bank lines and the older payment,
while the monthly PayPal payments sit on a separate page. The page's total is too low, and the PayPal top-ups (own
transfers, correctly not counted) appear on the "Fiktiva" page without the purchases they paid for, which reads as
"your subscription wasn't counted". The prefix rule in `shopIdentities` can't join them: it needs a 12-character
prefix, and short shop names are common.

`FIKTIVA* CLOUD SUB` is a card descriptor: the shop's short name, an asterisk, then the product. The bank side
already turns PayPal's version of it into the shop (`ihr einkauf bei\s+(.+?)(?:\.\s|$)` in `merchantKey`).

## The rule

In `shopIdentities` (`src/engine/sorting/shop-identity.ts`), **not** in `merchantKey`: learned choices are stored
under merchant keys, which must stay exactly as they are (`merchant.ts` says so twice).

- A key of the descriptor form `<head>*<rest>` or `<head> *<rest>` (the first `*`, a non-empty head and rest) joins
  the group of the key whose cleaned form equals the cleaned head, **only when such a key is in the supplied set**.
  Without a plain `<head>` key nothing changes (don't invent a shop from a descriptor alone).
- Payment processors are not shops: a head that `SHOP_PROCESSOR_PREFIX` (`merchant.ts`) matches (`sumup *…`,
  `sq *…`, `zettle_…`, …) never joins its head. Reuse that list; don't copy it.
- Several descriptors with the same head (`fiktiva* cloud sub`, `fiktiva *storage`) join that head's group when it
  is present.
- The existing anchors decide conflicts: a join that `join()` refuses (two different known shops) stays refused.
- The order of the input keys must not change any identity (as today).

Work out where the descriptor's raw form survives: `cleaned()` drops the `*`, so the rule has to look at the key
before cleaning. Keep the change inside `shopIdentities` and its helpers.

## Callers (check each, list them in the PR)

`shopIdentities` is used by `src/engine/sorting/sort.ts` (learned choices apply per identity: after this change a
choice learned for `fiktiva` also sorts `fiktiva* cloud sub`, which is intended, and the reverse), by
`src/engine/ledger-dashboard.ts`, by `src/data/web-ledger.ts` (the website) and by the app (name pages, own names per
shop, learned-rule coverage). Say in the PR, per caller, what changes for a person whose data has both forms, and
confirm nothing changes for data without a plain `<head>` key.

## Tests (made-up names only)

A case table in `src/engine/shop-identity.test.ts` (or next to the existing identity tests):
1. `fiktiva* cloud sub` + `fiktiva` → one identity. Also with `fiktiva *cloud sub` (space before the asterisk).
2. `fiktiva* cloud sub` alone, or with unrelated keys → identity unchanged from today.
3. `fiktiva* cloud sub` + `fiktiva *storage` + `fiktiva` → all one.
4. Processors: `sumup *baeckerei fiktiv` + `sumup` present → not joined; same for `sq *cafe fiktiv` + `sq`.
5. A known shop on either side (pick two list entries): a descriptor whose head is a known shop joins it; one whose
   join would merge two different known shops is refused.
6. Input order: shuffle the keys of cases 1–5; identities don't change.
7. End to end with the real functions: `merchantKey` of a PayPal-export row `FIKTIVA* CLOUD SUB` and of the bank
   line above, fed to `shopIdentities` together → one identity; `sortPayments` with a learned choice for `fiktiva`
   sorts the descriptor row the same way.
8. Every existing test passes unchanged, `merchantKey`'s above all (no merchant key changes).

## Done when

- `npm test` and `npm run typecheck` pass (shared Mac: before each run check `uptime` < 20 and that no other test
  suite runs; run the gate from a script file, never with the patterns on your own command line).
- Mutation check: take the new rule out once; tests 1, 3 and 7 must fail.
- PR open with the callers list, the case table and its results. Final message: what changed, test counts, anything
  the lead must check on real data (Claude checks it on the owner's files locally; you have none).

## Out of scope

`merchantKey`, the shop list, the app, the fixed-cost finder (brief 427 changes `fixed-costs.ts` in parallel: don't
touch it), how the app labels PayPal top-ups on a name page (the lead decides that with the owner).
