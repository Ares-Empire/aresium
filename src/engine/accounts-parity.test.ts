import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { test } from "node:test";
import { moneyReviewModule } from "../../scripts/money-review-module.js";
import { buildSampleSource } from "../data/sample-source.js";
import { buildWebSample } from "../data/web-sample.js";
import { withoutDashboardBalances, withoutSourceBalances } from "../../scripts/balance-parity.js";
import { buildDashboard, buildDashboardSource, buildLedgerDashboard, OWN_TRANSFERS, type DashboardSourceInput,
  type PhoneLedger, type SourcePayment } from "./index.js";
import { isEuro } from "../import/util.js";

const BASE = "dc6d17987397ee508ed754144d8f75a8f1588bb6";
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const ledgerFor = (rows: readonly SourcePayment[]): PhoneLedger => ({
  accounts: [], transferContext: [], excludedPaymentIds: [],
  importSpans: [...new Set(rows.map((p) => p.accountId!))].map((accountId) => {
    const dates = rows.filter((p) => p.accountId === accountId).map((p) => p.date.slice(0, 10)).sort();
    return { accountId, firstDay: dates[0], lastDay: dates.at(-1)!, isIncluded: true,
      source: accountId === "paypal" ? "paypal" : "bank" };
  }),
  balanceObservations: rows.flatMap((p) => p.balance == null || !isEuro(p.currency) ? [] : [{
    accountId: p.accountId!, paymentId: p.id, day: p.date.slice(0, 10), cents: Math.round(p.balance * 100),
  }]),
});
const category = { id: "food", name: "Fictional category", icon: "Tag", color: "#123456", excludeFromTotals: false };

test("426b: all-included phone and legacy fields compared to the pre-change engine", async (t) => {
  const historical = await moneyReviewModule(BASE);
  const old = historical.module;
  try {
    assert.deepEqual(json(buildWebSample()), json(old.buildWebSample()), "complete web sample, legacy path");
    assert.deepEqual(json(buildDashboard(buildSampleSource())), json(old.buildDashboard(old.buildSampleSource())),
      "complete static sample, legacy path");
    const balanceDeltas: Record<string, string[]> = {};
    let count = 0, extended = 0;
    function compare(name: string, input: DashboardSourceInput, expectedPhoneInput = input, changedIds: string[] = []) {
      count++;
      const legacy = old.buildDashboardSource(input);
      const baselineDashboard = old.buildLedgerDashboard(legacy, [...input.transactions], undefined, input.today);
      assert.deepEqual(buildDashboardSource(input), legacy, `${name}: legacy source`);
      assert.deepEqual(buildLedgerDashboard(buildDashboardSource(input), [...input.transactions], undefined, input.today),
        baselineDashboard, `${name}: legacy ledger dashboard`);

      const { accounts, categoryChangedPaymentIds, suspendedPaybacks, ...phoneSource } = buildDashboardSource({
        ...input, phoneLedger: input.phoneLedger ?? ledgerFor(input.transactions),
      });
      const { accounts: projected, categoryChangedPaymentIds: changed, suspendedPaybacks: suspended, ...phone } =
        buildLedgerDashboard({ ...phoneSource, accounts, categoryChangedPaymentIds, suspendedPaybacks },
          [...input.transactions], undefined, input.today);
      assert.ok(projected);
      const accountMonths = Object.keys(projected.months);
      assert.equal(accountMonths.at(-1), input.today.slice(0, 7), name);
      if (accountMonths.at(-1) !== phone.months.at(-1)?.key) extended++;
      assert.deepEqual(changed, changedIds, name);
      assert.deepEqual(suspended, [], name);
      const cleanMonths = phone.months.map(({ coverage, ...month }) => {
        assert.equal(coverage, "normal", name);
        return month;
      });
      const oldKeys = expectedPhoneInput === input ? legacy : old.buildDashboardSource(expectedPhoneInput);
      const expected = old.buildLedgerDashboard(oldKeys, [...input.transactions], undefined, input.today);
      assert.deepEqual(phone.overview.barMonthKeys, cleanMonths.map((m) => m.key));
      const { barMonthKeys, ...overview } = phone.overview;
      const cleanDashboard = {
        ...phone, overview, months: cleanMonths,
        transactions: phone.transactions.map(({ paypalTopUp, ...row }) =>
          changed?.includes(row.id) ? { ...row, paybackEligible: false } : row),
      };
      const comparableExpected = {
        ...expected, transactions: expected.transactions.map((row) =>
          changed?.includes(row.id) ? { ...row, paybackEligible: false } : row),
      };
      const cleanSource = { ...phoneSource, months: cleanMonths,
        transactions: phoneSource.transactions.map(({ paypalTopUp, ...p }) => p) };
      const cleanExpectedSource = withoutSourceBalances(oldKeys);
      const comparableSource = withoutSourceBalances(cleanSource);
      for (const key of Object.keys(cleanExpectedSource) as (keyof typeof cleanExpectedSource)[]) {
        assert.deepEqual(comparableSource[key], cleanExpectedSource[key], `${name}: source.${key}`);
      }
      const expectedFields = withoutDashboardBalances(comparableExpected);
      const actualFields = withoutDashboardBalances(cleanDashboard);
      for (const key of Object.keys(expectedFields) as (keyof typeof expectedFields)[]) {
        assert.deepEqual(actualFields[key], expectedFields[key], `${name}: dashboard.${key}`);
      }
      if (expectedPhoneInput !== input) {
        const previous = withoutDashboardBalances(baselineDashboard);
        const changedFields = Object.keys(expectedFields).filter((key) =>
          !isDeepStrictEqual(previous[key as keyof typeof previous], actualFields[key as keyof typeof actualFields]));
        if (changedFields.length) t.diagnostic(`${name}: existing dashboard field changes: ${changedFields.join(", ")}`);
      }
      const compareBalance = (field: string, a: unknown, b: unknown) => {
        if (!isDeepStrictEqual(a, b)) (balanceDeltas[name] ??= []).push(field);
      };
      compareBalance("openingBalance", cleanSource.openingBalance, oldKeys.openingBalance);
      compareBalance("balanceByDay", cleanSource.balanceByDay, oldKeys.balanceByDay);
      compareBalance("balanceUncertainDays", cleanSource.balanceUncertainDays, oldKeys.balanceUncertainDays);
      compareBalance("overview.balance", cleanDashboard.overview.balance, expected.overview.balance);
      for (const [month, data] of Object.entries(cleanDashboard.byMonth)) {
        const previous = expected.byMonth[month];
        compareBalance(`${month}.dayBalance`, data.dayBalance, previous.dayBalance);
        compareBalance(`${month}.endBalance`, data.endBalance, previous.endBalance);
        assert.equal(data.endBalance, projected.months[month].totalCents === null ? null : projected.months[month].totalCents / 100);
      }
      return { changed, phone, suspended };
    }

    const directory = new URL("fixtures/", import.meta.url);
    const files = (await readdir(directory, { recursive: true })).filter((name) => name.endsWith(".expected.json")).sort();
    for (const name of files) {
      const fixture = JSON.parse(await readFile(new URL(name, directory), "utf8"));
      const input: DashboardSourceInput = {
        today: "2026-12-10", categories: [category],
        transactions: fixture.transactions.map((p: Record<string, unknown>, i: number) => ({
          ...p, id: `fictional-${i}`, accountId: name === "paypal.csv.expected.json" ? "paypal" : "bank",
          date: p.bookingDate, amount: Number(p.amount), balance: p.balance == null ? null : Number(p.balance), category: category.name,
        })),
      };
      compare(name, input);
    }
    const web = buildWebSample();
    for (const [name, sample] of [["static sample", buildSampleSource()], ["web sample", web]] as const) {
      const input: DashboardSourceInput = {
        today: "2026-06-11", receipts: "cashEntries" in sample ? sample.cashEntries : undefined,
        categories: sample.categories.filter((c) => c.name !== "Uncategorised").map((c) => ({
          ...c, excludeFromTotals: c.kind === "transfer", side: c.kind === "transfer" ? undefined : c.kind,
        })),
        transactions: sample.transactions.filter((p) => !p.receiptId && !p.coveredBy).map((p) => ({
          ...p, accountId: "bank", externalId: p.id, currency: "EUR", description: p.place, counterparty: p.place,
          category: p.categoryName === "Uncategorised" ? null : p.categoryName,
        })),
      };
      compare(name, input, { ...input, transactions: input.transactions.filter((p) => p.date <= input.today) });
      t.diagnostic(`${name}: future sample rows clipped: ${input.transactions.filter((p) => p.date > input.today).length}`);
    }

    const pay = (id: string, date: string, amount: number, extra: Partial<SourcePayment> = {}): SourcePayment => ({
      id, externalId: id, date, amount, description: "Fictional shop", accountId: "bank",
      currency: "EUR", category: category.name, ...extra,
    });
    const data: DashboardSourceInput = {
      today: "2026-04-04",
      categories: [category, { ...category, id: OWN_TRANSFERS, name: "Transfers", excludeFromTotals: true }],
      transactions: [
        pay("uncovered", "2026-02-02", -62, { counterparty: "PayPal", category: "Transfers", categorySource: "structural" }),
        pay("today", "2026-04-04", 5.01, { balance: 505.01 }),
        pay("tomorrow", "2026-04-05", 81, { balance: 586.01 }),
      ],
    };
    const delta = compare("uncovered debit and tomorrow", data, {
      ...data,
      transactions: [{ ...data.transactions[0], category: null }, data.transactions[1]],
    }, ["uncovered"]);
    assert.deepEqual(delta.changed, ["uncovered"]);
    assert.equal(delta.phone.total.expense, 62);
    assert.equal(delta.phone.total.income, 5.01);
    assert.equal(delta.phone.transactions.find((p) => p.id === "uncovered")!.paybackEligible, false);
    const uncertain = compare("uncertain same-day closing", {
      today: "2026-02-05", categories: [category], transactions: [
        pay("debit", "2026-02-03", -20, { balance: 80 }),
        pay("credit", "2026-02-03", 20, { balance: 100 }),
        pay("closing", "2026-02-05", -5, { balance: 95 }),
      ],
    });
    assert.deepEqual(uncertain.phone.byMonth["2026-02"].dayBalance, [null, null, null, 100, 95]);
    const joined: DashboardSourceInput = {
      today: "2026-04-30", categories: [category],
      transactions: [pay("booking", "2026-05-01", -30)],
      receipts: [{ id: "receipt", date: "2026-04-30", method: "card", total: 30, currency: "EUR", category: category.name,
        shop: "Fictional shop", paymentId: "booking" }],
    };
    const receipt = compare("receipt joined to tomorrow", joined, { ...joined, transactions: [] });
    assert.equal(receipt.phone.transactions[0].provisional, true);
    assert.equal(receipt.phone.total.expense, 30);
    t.diagnostic(`${count} inputs: ${files.length} bank fixtures, 2 complete samples and 3 focused delta fixtures`);
    t.diagnostic(`Accounts reaches today beyond the last Result month in ${extended} inputs`);
    for (const [name, fields] of Object.entries(balanceDeltas)) t.diagnostic(`${name}: ${fields.join(", ")}`);
  } finally {
    await historical.close();
  }
});
