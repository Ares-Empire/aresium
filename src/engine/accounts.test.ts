import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDashboard, buildDashboardSource, type DashboardSourceInput, type SourcePayment, type SourceReceipt } from "./index.js";
import { accountsTimeline } from "./accounts.js";

const categories = [
  ["food", "Food"], ["own-transfers", "Transfers"], ["savings-investing", "Savings"], ["sale", "Sale"],
].map(([id, name]) => ({ id, name, icon: "Tag", color: "#123456", excludeFromTotals: name === "Transfers" || name === "Savings" }));
const p = (id: string, date: string, amount: number, extra: Partial<SourcePayment> = {}): SourcePayment => ({
  id, externalId: id, date, amount, accountId: "bank", currency: "EUR", category: "Food", description: "Fictional shop", ...extra,
});
const r = (id: string, date: string, total: number, extra: Partial<SourceReceipt> = {}): SourceReceipt => ({
  id, date, total, method: "cash", paymentId: null, currency: "EUR", shop: "Fictional shop", category: "Food", ...extra,
});

test("monthly reconciliation traces actual booked, transfer, receipt, cash, FX and payback contributions", () => {
  const conversion = { Type: "General Currency Conversion", "Reference Txn ID": "purchase" };
  const input: DashboardSourceInput = {
    today: "2026-03-15", categories, phoneLedger: { accounts: [], transferContext: [], excludedPaymentIds: [], importSpans: [] },
    transactions: [
      p("withdrawal", "2026-01-03", -40, { description: "Geldautomat" }),
      p("meal", "2026-01-05", -44.62, { tags: ["Sale"] }),
      p("to-savings", "2026-01-10", -200, { category: "Savings" }),
      p("at-savings", "2026-01-10", 200, { category: "Savings", accountId: "savings" }),
      p("to-wallet", "2026-01-16", -10, { category: "Transfers" }),
      p("at-wallet", "2026-01-16", 10, { category: "Transfers", accountId: "wallet" }),
      p("one-side", "2026-02-01", -7.5, { category: "Transfers" }),
      p("payback", "2026-02-02", 30.21, { paysBack: [{ payment: "meal", amount: 20.12 }] }),
      p("sale", "2026-02-08", 67.19, { category: "Sale" }),
      p("purchase", "2026-02-27", -16, { currency: "USD", accountId: "paypal" }),
      p("usd", "2026-03-01", 16, { currency: "USD", accountId: "paypal", raw: conversion }),
      p("eur", "2026-03-01", -14.37, { accountId: "paypal", raw: conversion }),
      p("funding", "2026-03-01", 14.37, { accountId: "paypal", description: "General Card Deposit" }),
    ],
    receipts: [
      r("cash-receipt", "2026-01-05", 12.34, { paidFrom: "withdrawal" }),
      r("provisional", "2026-02-06", 30, { method: "card" }),
      r("cash-in", "2026-03-01", 17.17, { kind: "manual", direction: "in" }),
      r("cash-out", "2026-03-02", 3.04, { kind: "manual", paidFrom: "cash-in" }),
    ],
  };
  const dashboard = buildDashboard(buildDashboardSource(input));
  const accounts = dashboard.accounts!;
  const [jan, feb, mar] = Object.values(accounts.months);
  assert.deepEqual([jan.bookedChangeCents, feb.bookedChangeCents, mar.bookedChangeCents], [-8462, 8990, 0]);
  assert.deepEqual([jan.resultCents, feb.resultCents, mar.resultCents], [-6450, 3291, 1413]);
  assert.deepEqual([jan.paybackAdjustmentCents, feb.paybackAdjustmentCents], [-2012, 2012]);
  assert.deepEqual([jan.receiptAndCashEntriesCents, jan.coveredCashCents], [1234, -1234]);
  assert.deepEqual([feb.receiptAndCashEntriesCents, mar.receiptAndCashEntriesCents], [3000, -1413]);
  assert.deepEqual([feb.paypalFoldingTimingCents, mar.paypalFoldingTimingCents], [1437, -1437]);
  assert.deepEqual([jan.savingsAndInvestingCents, jan.savingsAndInvestingOutCents, jan.savingsAndInvestingInCents], [0, 20000, 20000]);
  assert.deepEqual([jan.ownTransfersCents, jan.ownTransfersOutCents, jan.ownTransfersInCents, jan.notCountedGrossCents],
    [0, 1000, 1000, 2000]);
  assert.deepEqual([feb.ownTransfersCents, feb.notCountedGrossCents, mar.ownTransfersCents], [-750, 750, 1437]);
  assert.deepEqual(accounts.transfersByMonth["2026-03"], [
    { paymentId: "funding", accountId: "paypal", day: "2026-03-01", cents: 1437, kind: "ownTransfers", transferOnly: true },
  ]);
  assert.deepEqual(accounts.changePoints.map((point) => point.changeSinceStartCents), [-8462, 528, 528]);
  assert.deepEqual(accounts.absolutePoints.map((point) => point.totalCents), [null, null, null]);
  for (const month of Object.values(accounts.months)) {
    assert.equal(month.bookedChangeCents, month.resultCents + month.savingsAndInvestingCents + month.ownTransfersCents
      + month.paybackAdjustmentCents + month.receiptAndCashEntriesCents + month.coveredCashCents + month.paypalFoldingTimingCents);
  }
  const off = buildDashboard(buildDashboardSource({ ...input, subtractPaybacks: false })).accounts!.months;
  assert.deepEqual([off["2026-01"].paybackAdjustmentCents, off["2026-02"].paybackAdjustmentCents], [0, 0]);
  assert.deepEqual([off["2026-01"].resultCents, off["2026-02"].resultCents], [-8462, 5303]);
  const broken = buildDashboardSource(input);
  broken.accounts!.months["2026-01"].coveredCashCents++;
  const rejected = buildDashboard(broken);
  assert.deepEqual(rejected.accounts!.error, { code: "reconciliationMismatch", monthKey: "2026-01" });
  assert.deepEqual(rejected.accounts!.months, {});
  assert.deepEqual(rejected.total, dashboard.total);
  assert.deepEqual(rejected.transactions, dashboard.transactions);
});

test("a typed closing and a bank closing support opposite sides of a recorded deletion gap", () => {
  const input: DashboardSourceInput = {
    today: "2026-05-04", categories,
    transactions: [
      p("opening", "2026-01-09", 100), p("other-start", "2026-02-04", 5, { accountId: "wallet" }),
      p("bank-close", "2026-02-12", -10), p("post-gap", "2026-04-04", -15),
      p("typed-day", "2026-05-04", -14.01), p("tomorrow", "2026-05-05", -77),
      p("usd", "2026-05-03", 18, { currency: "USD", balance: 900 }),
    ],
    phoneLedger: {
      accounts: [
        { id: "bank", typedBalance: { day: "2026-05-04", currency: "EUR", cents: 6500 } },
        { id: "wallet", typedBalance: { day: "2026-02-04", currency: "EUR", cents: 500 } },
      ], transferContext: [], importSpans: [], excludedPaymentIds: [],
      balanceObservations: [{ accountId: "bank", paymentId: "bank-close", day: "2026-02-12", cents: 9401 }],
      balanceBreaks: [{ accountId: "bank", firstDay: "2026-03-01", lastDay: "2026-03-31", reason: "deletedBooking" }],
    },
  };
  const source = buildDashboardSource(input);
  const a = buildDashboard(source).accounts!;
  assert.equal(source.balanceByDay["2026-01-08"], null);
  assert.deepEqual(a.months["2026-01"].rows[0], {
    accountId: "bank", balanceCents: 10401, changeCents: 10000, source: "bank", sourceDay: "2026-02-12",
  });
  assert.deepEqual(Object.values(a.months).map((month) => [month.knownCount, month.accountCount, month.totalCents]),
    [[1, 2, null], [2, 2, 9901], [1, 2, null], [2, 2, 8401], [2, 2, 7000]]);
  assert.deepEqual(a.latest.rows[0], {
    accountId: "bank", balanceCents: 6500, changeCents: -1401, source: "typed", sourceDay: "2026-05-04",
  });
  assert.deepEqual(a.absolutePoints.map((point) => point.totalCents), [null, 10901, 9901, null, null, 8401, 7000]);
  assert.deepEqual(a.changePoints.map((point) => point.changeSinceStartCents), [10000, 10500, 9500, 9500, 9500, 8000, 6599]);
  assert.equal(a.months["2026-05"].openingCents, 8401);
  assert.equal(a.months["2026-04"].openingCents, null);
  assert.equal(source.balanceByDay["2026-01-09"], null);
  assert.equal(source.balanceByDay["2026-05-05"], undefined);
});

test("an earlier typed anchor can advance through the first included booking without showing a prior balance", () => {
  const input: DashboardSourceInput = {
    today: "2026-03-05", categories, transactions: [p("first", "2026-03-04", -2.01)],
    phoneLedger: {
      accounts: [{ id: "bank", typedBalance: { day: "0206-02-27", cents: 800, currency: "EUR" } }],
      importSpans: [], transferContext: [], excludedPaymentIds: [],
    },
  };
  const source = buildDashboardSource(input);
  assert.equal(source.balanceByDay["2026-03-03"], null);
  assert.equal(source.balanceByDay["2026-03-04"], 5.99);
  assert.deepEqual(source.accounts!.latest.rows[0], {
    accountId: "bank", balanceCents: 599, changeCents: -201, source: "typed", sourceDay: "0206-02-27",
  });
  const blocked = buildDashboardSource({ ...input, phoneLedger: { ...input.phoneLedger!,
    balanceBreaks: [{ accountId: "bank", firstDay: "2026-03-02", lastDay: "2026-03-02", reason: "leftOutBooking" }],
  } });
  assert.equal(blocked.accounts!.latest.totalCents, null);
  assert.equal(blocked.accounts!.latest.rows[0].changeCents, -201);
});

// design row 23
test("an open-start break blocks an earlier typed anchor and clips the timeline to the first booking", () => {
  const firstDay = "2026-09-20", lastDay = "2026-09-30", today = "2026-10-02";
  const transactions = [p("first", firstDay, -10)];
  const phoneLedger = {
    accounts: [{ id: "bank", typedBalance: { day: "2026-08-31", cents: 10000, currency: "EUR" as const } }],
    importSpans: [], transferContext: [], excludedPaymentIds: [],
    balanceBreaks: [{ accountId: "bank", firstDay: "1900-01-01", lastDay, reason: "unreliableStatement" as const }],
  };
  assert.deepEqual(accountsTimeline(transactions, phoneLedger, [], today).evidenceDays, [firstDay, lastDay]);
  const source = buildDashboardSource({ today, categories, transactions, phoneLedger });
  assert.equal(source.balanceByDay[firstDay], null);
  assert.equal(source.accounts!.latest.totalCents, null);
});

test("a typed end-of-day balance on a gap's last day anchors only that day and later days", () => {
  const input: DashboardSourceInput = {
    today: "2026-03-05", categories,
    transactions: [p("first", "2026-03-01", 20), p("same-day", "2026-03-03", -5), p("later", "2026-03-05", -2.01)],
    phoneLedger: {
      accounts: [{ id: "bank", typedBalance: { day: "2026-03-03", cents: 800, currency: "EUR" } }],
      importSpans: [], transferContext: [], excludedPaymentIds: [],
      balanceBreaks: [{ accountId: "bank", firstDay: "2026-03-02", lastDay: "2026-03-03", reason: "leftOutBooking" }],
    },
  };
  const source = buildDashboardSource(input);
  assert.deepEqual(Object.values(source.balanceByDay), [null, null, 8, 8, 5.99]);
  assert.equal(source.accounts!.latest.rows[0].changeCents, 1299);
});

test("the Accounts projection reports a missing EUR account ID while the dashboard keeps its Result", () => {
  const dashboard = buildDashboard(buildDashboardSource({
    today: "2026-02-08", categories, transactions: [p("unassigned", "2026-02-03", -27.13, { accountId: null })],
    phoneLedger: { accounts: [], importSpans: [], transferContext: [], excludedPaymentIds: [] },
  }));
  assert.deepEqual(dashboard.accounts!.error, { code: "missingAccountId", paymentId: "unassigned" });
  assert.equal(dashboard.accounts!.latest.totalCents, null);
  assert.equal(dashboard.total.expense, 27.13);
  assert.deepEqual(dashboard.overview.barMonthKeys, ["2026-02"]);
  assert.equal(dashboard.transactions[0].id, "unassigned");
});

test("the Accounts chart reaches today and breaks across trailing and mid-month recorded gaps", () => {
  for (const [firstDay, lastDay, expected] of [
    ["2026-02-01", "2026-02-28", [10000, null, null, 5000, 5000, 5000]],
    ["2026-02-05", "2026-02-10", [10000, null, null, 5000, 5000, 5000, 5000]],
  ] as const) {
    const anchor = "2026-04-15";
    const dashboard = buildDashboard(buildDashboardSource({
      today: "2026-04-20", categories, transactions: [p("only", "2026-01-10", 100)],
      phoneLedger: {
        accounts: [{ id: "bank", typedBalance: { day: anchor, cents: 5000, currency: "EUR" } }],
        importSpans: [], transferContext: [], excludedPaymentIds: [],
        balanceObservations: [{ accountId: "bank", paymentId: "only", day: "2026-01-10", cents: 10000 }],
        balanceBreaks: [{ accountId: "bank", firstDay, lastDay, reason: "deletedBooking" }],
      },
    }));
    const accounts = dashboard.accounts!;
    assert.deepEqual(Object.keys(accounts.months), ["2026-01", "2026-02", "2026-03", "2026-04"]);
    assert.deepEqual(dashboard.overview.barMonthKeys, ["2026-01"]);
    assert.deepEqual(accounts.absolutePoints.map(({ totalCents }) => totalCents), expected);
    assert.equal(accounts.absolutePoints.find((point) => point.asOf === firstDay)?.totalCents, null);
    assert.equal(accounts.absolutePoints.find((point) => point.asOf === anchor)?.totalCents, 5000);
    assert.equal(accounts.absolutePoints.at(-1)?.asOf, "2026-04-20");
    assert.deepEqual(accounts.changePoints.map((point) => point.changeSinceStartCents), expected.map(() => 10000));
  }
});

test("breaks on an omitted account or before the first booking add no Accounts months or points", () => {
  const input: DashboardSourceInput = {
    today: "2026-01-31", categories, transactions: [p("first", "2026-01-10", 100)],
    phoneLedger: {
      accounts: [{ id: "bank" }, { id: "paypal" }],
      importSpans: [], transferContext: [], excludedPaymentIds: ["omitted"],
    },
  };
  const baseline = buildDashboard(buildDashboardSource(input)).accounts;
  assert.deepEqual(Object.keys(baseline!.months), ["2026-01"]);
  assert.deepEqual(baseline!.absolutePoints, [{ asOf: input.today, totalCents: null }]);
  for (const [accountId, firstDay, lastDay, reason] of [
    ["paypal", "2025-08-03", "2025-08-07", "leftOutBooking"],
    ["bank", "2025-08-03", "2026-01-09", "deletedBooking"],
    ["unrelated", "0206-01-03", "0206-01-07", "deletedBooking"],
  ] as const) {
    const source = buildDashboardSource({ ...input, phoneLedger: { ...input.phoneLedger!,
      balanceBreaks: [{ accountId, firstDay, lastDay, reason }],
    } });
    assert.deepEqual(buildDashboard(source).accounts, baseline, firstDay);
  }
});

test("an older break still blocks an admitted booking, with chart points clipped to projected history", () => {
  const source = buildDashboardSource({
    today: "2026-01-31", categories, transactions: [p("first", "2026-01-10", 100)],
    phoneLedger: {
      accounts: [{ id: "bank", typedBalance: { day: "2026-01-15", cents: 9000, currency: "EUR" } }],
      importSpans: [], transferContext: [], excludedPaymentIds: [],
      balanceBreaks: [{ accountId: "bank", firstDay: "0206-01-03", lastDay: "2026-01-12", reason: "deletedBooking" }],
    },
  });
  const { months, absolutePoints } = buildDashboard(source).accounts!;
  assert.deepEqual(Object.keys(months), ["2026-01"]);
  assert.deepEqual(absolutePoints, [
    { asOf: "2026-01-10", totalCents: null }, { asOf: "2026-01-12", totalCents: null },
    { asOf: "2026-01-15", totalCents: 9000 }, { asOf: "2026-01-31", totalCents: 9000 },
  ]);
});

test("impossible, reversed and future breaks leave the Accounts timeline and typed reconstruction intact", () => {
  const input: DashboardSourceInput = {
    today: "2026-03-05", categories, transactions: [p("first", "2026-03-04", -2.01)],
    phoneLedger: {
      accounts: [{ id: "bank", typedBalance: { day: "2026-03-01", cents: 800, currency: "EUR" } }],
      importSpans: [], transferContext: [], excludedPaymentIds: [],
    },
  };
  const baseline = buildDashboardSource(input);
  assert.equal(baseline.accounts!.latest.totalCents, 599);
  for (const [firstDay, lastDay] of [
    ["2026-02-31", "2026-03-04"], ["2026-03-05", "2026-03-33"],
    ["2026-03-03", "2026-03-02"], ["2026-03-06", "2026-03-08"],
  ]) {
    const source = buildDashboardSource({ ...input, phoneLedger: { ...input.phoneLedger!,
      balanceBreaks: [{ accountId: "bank", firstDay, lastDay, reason: "deletedBooking" }],
    } });
    assert.deepEqual(source, baseline, `${firstDay} through ${lastDay}`);
  }
});

test("a first Result month after the cutoff cannot extend the Accounts timeline", () => {
  const today = "2026-01-31";
  const timeline = accountsTimeline([p("future", "2026-02-01", 100)], {
    accounts: [], importSpans: [], transferContext: [], excludedPaymentIds: [],
  }, [{ key: "2026-02", label: "Feb 2026", short: "Feb", year: 2026, month: 1, days: 28, partial: false }], today);
  assert.deepEqual(timeline.months, [{ key: "2026-01", asOf: today }]);
});

test("a reconciliation error empties Accounts while preserving the separately derived booking balances", () => {
  const source = buildDashboardSource({
    today: "2026-01-05", categories, transactions: [p("opening", "2026-01-02", 100), p("debit", "2026-01-04", -2)],
    phoneLedger: {
      accounts: [], importSpans: [], transferContext: [], excludedPaymentIds: [],
      balanceObservations: [
        { accountId: "bank", paymentId: "opening", day: "2026-01-02", cents: 10000 },
        { accountId: "bank", paymentId: "debit", day: "2026-01-04", cents: 9700 },
      ],
    },
  });
  source.accounts!.months["2026-01"].bookedChangeCents++;
  const dashboard = buildDashboard(source);
  assert.deepEqual(dashboard.accounts, {
    error: { code: "reconciliationMismatch", monthKey: "2026-01" },
    latest: { asOf: "2026-01-05", knownCount: 0, accountCount: 0, totalCents: null, rows: [] },
    months: {}, absolutePoints: [], changePoints: [], transfersByMonth: {},
  });
  assert.equal(source.openingBalance, null);
  assert.deepEqual(Object.values(source.balanceByDay), [null, 100, null, 97, 97]);
  assert.deepEqual(dashboard.byMonth["2026-01"].dayBalance, Object.values(source.balanceByDay));
  assert.equal(dashboard.byMonth["2026-01"].endBalance, 97);
  assert.deepEqual(dashboard.overview.balance, [97]);
  assert.deepEqual(dashboard.balanceUncertainDays, [{ date: "2026-01-04", accountId: "bank" }]);
});

test("an empty ledger has one Accounts month ending today and no Result months", () => {
  const today = "2026-01-05";
  const dashboard = buildDashboard(buildDashboardSource({
    today, categories, transactions: [],
    phoneLedger: { accounts: [], importSpans: [], transferContext: [], excludedPaymentIds: [] },
  }));
  assert.deepEqual(dashboard.months, []);
  const accounts = dashboard.accounts!;
  assert.deepEqual(Object.keys(accounts.months), ["2026-01"]);
  assert.deepEqual(accounts.latest, { asOf: today, knownCount: 0, accountCount: 0, totalCents: null, rows: [] });
  assert.deepEqual(accounts.absolutePoints, [{ asOf: today, totalCents: null }]);
  assert.deepEqual(accounts.changePoints, [{ asOf: today, changeSinceStartCents: 0 }]);
});
