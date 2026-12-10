import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { parseCamt } from "../import/camt.js";
import { isEuro, sameCurrency } from "../import/util.js";
import { parseVrBankCsv } from "../import/vrbank-csv.js";
import { buildDashboard, buildDashboardSource, buildLedgerDashboard, matchReceipt, ownTransfers, readBankFile, readBankText } from "./index.js";
import { paypalConversionRows } from "./paypal.js";
import { readArchive } from "./readers/archive.js";
import type { SourcePayment, SourceReceipt } from "./source.js";

const categories = [
  { name: "Membership", icon: "Tag", color: "#123456", excludeFromTotals: false },
  { name: "Pay", icon: "Tag", color: "#123456", excludeFromTotals: false },
  { name: "Transfer", icon: "Tag", color: "#123456", excludeFromTotals: true },
];

const bankBookings = [
  ["2026-01-03", "EUR", -24, "Fictional Club"],
  ["2026-02-03", "EUR", -24, "Fictional Club"],
  ["2026-03-03", "EUR", -24, "Fictional Club"],
  ["2026-04-03", "GBP", -24, "Fictional Club"],
  ["2026-04-05", "EUR", 100, "Fictional Works"],
] as const;
type Booking = readonly [date: string, currency: string | null, amount: number, name: string];
const camtOf = (bookings: readonly Booking[], accountCurrency = "EUR", accountIdXml = "") => `<Document><BkToCstmrStmt><Stmt><Acct>${accountIdXml}<Ccy>${accountCurrency}</Ccy></Acct>
  ${bookings.map(([date, currency, amount, name]) => `<Ntry>
    <Amt${currency === null ? "" : ` Ccy="${currency}"`}>${Math.abs(amount)}</Amt><CdtDbtInd>${amount < 0 ? "DBIT" : "CRDT"}</CdtDbtInd>
    <BookgDt><Dt>${date}</Dt></BookgDt>
    <NtryDtls><TxDtls><RltdPties><${amount < 0 ? "Cdtr" : "Dbtr"}><Nm>${name}</Nm></${amount < 0 ? "Cdtr" : "Dbtr"}></RltdPties>
    </TxDtls></NtryDtls>
  </Ntry>`).join("")}</Stmt></BkToCstmrStmt></Document>`;
const csvOf = (bookings: readonly Booking[]) => [
  "IBAN Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Währung;Soll/Haben;Saldo nach Buchung",
  ...bookings.map(([date, currency, amount, name]) => {
    const day = date.split("-").reverse().join(".");
    return `;${day};${day};${name};Überweisung;;${Math.abs(amount)},00;${currency};${amount < 0 ? "S" : "H"};`;
  }),
].join("\n");
const camt = camtOf(bankBookings);
const csv = csvOf(bankBookings);

function read(text: string, savedLayouts?: Parameters<typeof readBankText>[1]): SourcePayment[] {
  const file = readBankText(text, savedLayouts);
  assert.equal(file.needsLayout, undefined);
  return file.transactions.map((row) => ({
    ...row, id: row.externalId, date: row.bookingDate, amount: Number(row.amount),
    balance: row.balance == null ? null : Number(row.balance), category: row.amount.startsWith("-") ? "Membership" : "Pay",
  }));
}

function dashboards(transactions: SourcePayment[], receipts: SourceReceipt[] = []) {
  const today = "2026-05-01";
  const source = buildDashboardSource({ transactions, categories, today, receipts });
  return { plain: buildDashboard(source), ledger: buildLedgerDashboard(source, transactions, undefined, today) };
}

function checkExcluded(transactions: SourcePayment[], currency: string) {
  const payment = transactions.find((row) => sameCurrency(row.currency, currency))!;
  assert.ok(payment);
  const expected = dashboards(transactions.filter((row) => row !== payment));
  const actual = dashboards(transactions);
  for (const [result, baseline] of [[actual.plain, expected.plain], [actual.ledger, expected.ledger]]) {
    const row = result.transactions.find((t) => t.id === payment.id)!;
    assert.equal(row.amount, payment.amount);
    assert.equal(row.uncountedCurrency, currency);
    assert.equal(row.categoryName, payment.category);
    assert.deepEqual(row.categoriesIn, []);
    assert.deepEqual(row.incomeBuckets, []);
    assert.deepEqual(result.total, baseline.total);
    assert.deepEqual(result.byMonth, baseline.byMonth);
    assert.deepEqual(result.categories, baseline.categories);
    assert.deepEqual(result.spend, baseline.spend);
    assert.deepEqual(result.income, baseline.income);
  }
  assert.equal(actual.ledger.transactions.find((t) => t.id === payment.id)?.paybackEligible, false);
  assert.deepEqual(actual.ledger.fixedCosts, expected.ledger.fixedCosts);
  assert.equal(actual.ledger.fixedCosts.expenses.monthlyTotal, 24);
  assert.deepEqual(actual.ledger.monthlyAverage, expected.ledger.monthlyAverage);
}

for (const [format, text] of [["CAMT", camt], ["Volksbank CSV", csv]] as const) {
  test(`${format} keeps a GBP payment out of the euro totals and fixed costs`, () => {
    const payments = read(text);
    assert.equal(payments.length, bankBookings.length);
    checkExcluded(payments, "GBP");
  });
}

for (const [format, file] of [["CAMT", camtOf], ["Volksbank CSV", csvOf]] as const) {
  test(`${format} reads a currency code in small letters as that currency: euros count, pounds don't`, () => {
    const lower = bankBookings.map(([date, currency, amount, name]) => [date, currency.toLowerCase(), amount, name] as const);
    const payments = read(file(lower));
    const expected = bankBookings.map(([, currency]) => currency);
    assert.deepEqual(payments.map((row) => row.currency), expected);
    if (format === "Volksbank CSV") assert.deepEqual(parseVrBankCsv(file(lower)).transactions.map((row) => row.currency), expected);
    checkExcluded(payments, "GBP");
  });
}

test("PayPal counts a foreign purchase only when it has a euro leg", () => {
  const header = "Datum,Name,Typ,Währung,Brutto,Netto,Transaktionscode,Auswirkung auf Guthaben,Zugehöriger Transaktionscode";
  const purchase = "03.04.2026,Fictional Club,PayPal Express-Zahlung,USD,-24,-24,FICTIONAL-USD,Debit,";
  const conversion = "03.04.2026,,Allgemeine Währungsumrechnung,EUR,-20,-20,FICTIONAL-EUR,Debit,FICTIONAL-USD";
  const euroPayments = read(csv).filter((row) => isEuro(row.currency));
  checkExcluded([...euroPayments, ...read([header, purchase].join("\n"))], "USD");

  const { ledger } = dashboards([...euroPayments, ...read([header, purchase, conversion].join("\n"))]);
  const paid = ledger.transactions.find((row) => row.id === "FICTIONAL-USD")!;
  assert.equal(paid.amount, -20);
  assert.equal(paid.uncountedCurrency, undefined);
  assert.equal(ledger.transactions.some((row) => row.id === "FICTIONAL-EUR"), false);
  assert.equal(ledger.byMonth["2026-04"].expense, 20);
  assert.equal(ledger.byMonth["2026-04"].income - ledger.byMonth["2026-04"].expense, 80);
});

test("PayPal matches a euro conversion whose currency is written in small letters", () => {
  const header = "Datum,Name,Typ,Währung,Brutto,Netto,Transaktionscode,Auswirkung auf Guthaben,Zugehöriger Transaktionscode";
  const purchase = "03.04.2026,Fictional Club,PayPal Express-Zahlung,usd,-24,-24,FICTIONAL-USD,Debit,";
  const conversion = "03.04.2026,,Allgemeine Währungsumrechnung,eur,-20,-20,FICTIONAL-EUR,Debit,FICTIONAL-USD";
  const payments = read([header, purchase, conversion].join("\n"));
  assert.deepEqual(payments.map((row) => row.currency), ["USD", "EUR"]);
  const { ledger } = dashboards(payments);
  const paid = ledger.transactions.find((row) => row.id === "FICTIONAL-USD")!;
  assert.equal(paid.amount, -20);
  assert.equal(paid.uncountedCurrency, undefined);
  assert.equal(ledger.byMonth["2026-04"].expense, 20);
});

test("foreign income leaves category sides, regular income and the range averaged in euros alone", () => {
  const euroPayments = read(csv).filter((row) => isEuro(row.currency));
  const pay = euroPayments.find((row) => row.amount > 0)!;
  const gbp = ["2025-11-03", "2025-12-03", "2026-01-03", "2026-06-03"].map((date) => ({
    ...pay, id: date, externalId: date, date, currency: "GBP", category: "Membership",
  }));
  const { ledger } = dashboards([...gbp, ...euroPayments]);
  const baseline = dashboards(euroPayments).ledger;
  assert.deepEqual(ledger.categories, baseline.categories);
  assert.deepEqual(ledger.total, baseline.total);
  assert.deepEqual(ledger.fixedCosts, baseline.fixedCosts);
  assert.deepEqual(ledger.monthlyAverage, baseline.monthlyAverage);
  for (const payment of gbp) {
    const row = ledger.transactions.find((t) => t.id === payment.id)!;
    assert.equal(row.uncountedCurrency, "GBP");
    assert.deepEqual(row.incomeBuckets, []);
  }
});

test("older payment JSON without currency still counts in euros", () => {
  const legacy: SourcePayment = JSON.parse(`{
    "id": "legacy", "externalId": "legacy", "date": "2026-03-03",
    "amount": -15, "description": "Fictional Club", "category": "Membership"
  }`);
  const { ledger } = dashboards([legacy]);
  assert.equal(ledger.total.expense, 15);
  assert.equal(ledger.transactions[0].uncountedCurrency, undefined);
  assert.equal(ledger.transactions[0].paybackEligible, true);
});

test("a stored payment whose code is in small letters: \"eur\" counts in euros, \"chf\" in no total", () => {
  const stored = (id: string, currency: string): SourcePayment => ({
    id, externalId: id, date: "2026-03-03", amount: -15, description: "Fictional Club", category: "Membership", currency,
  });
  const { ledger } = dashboards([stored("euro", " eur "), stored("franc", "chf")]);
  assert.equal(ledger.total.expense, 15);
  assert.equal(ledger.transactions.find((row) => row.id === "euro")?.uncountedCurrency, undefined);
  assert.equal(ledger.transactions.find((row) => row.id === "franc")?.uncountedCurrency, "CHF");
});

test("stored PayPal conversion in eur folds a usd purchase into €20 of spending", () => {
  const purchase: SourcePayment = {
    id: "purchase", externalId: "purchase", date: "2026-04-03", amount: -24, currency: "usd",
    category: "Membership", description: "Fictional Club", raw: { Typ: "PayPal Express-Zahlung" },
  };
  const conversion: SourcePayment = {
    id: "conversion", externalId: "conversion", date: purchase.date, amount: -20, currency: "eur",
    category: "Transfer", description: "Allgemeine Währungsumrechnung",
    raw: { Typ: "Allgemeine Währungsumrechnung", "Zugehöriger Transaktionscode": purchase.externalId },
  };
  const { ledger } = dashboards([purchase, conversion]);
  assert.deepEqual(ledger.transactions.map(({ id, amount, uncountedCurrency }) => [id, amount, uncountedCurrency]),
    [["purchase", -20, undefined]]);
  assert.deepEqual(ledger.total.categories, [{ name: "Membership", total: 20 }]);
  assert.equal(ledger.total.expense, 20);
  assert.equal(paypalConversionRows([{ ...purchase, currency: "eur" }, conversion]).size, 0);
});

test("MT940 reads chf balances and keeps the francs out of euro totals and in the right ZIP account", () => {
  const account = "99999999/0000000001";
  const mt940 = [":20:FICTIONAL", `:25:${account}`, ":28C:1/1", ":60F:C260402chf100,00",
    ":61:260403D24,00NTRFNONREF", ":62F:C260403chf76,00", "-"].join("\n");
  const file = readBankText(mt940);
  assert.equal(file.account?.currency, "CHF");
  assert.equal(file.transactions.length, 1);
  assert.equal(file.transactions[0].currency, "CHF");
  assert.equal(file.transactions[0].balance, "76.00");
  assert.equal(readBankText(mt940.replace("chf76", "chf75")).transactions[0].balance, undefined);
  assert.equal(file.transactions[0].externalId, readBankText(mt940.replaceAll("chf", "CHF")).transactions[0].externalId);
  const { ledger } = dashboards(read(mt940));
  assert.equal(ledger.total.expense, 0);
  assert.equal(ledger.transactions[0].uncountedCurrency, "CHF");

  const camt = camtOf([["2026-04-04", "CHF", -12, "Fictional Club"]], "CHF", `<Id><Othr><Id>${account}</Id></Othr></Id>`);
  const zip = zipSync({ "statement.sta": strToU8(mt940), "statement.xml": strToU8(camt) });
  assert.deepEqual(readBankFile(zip).transactions.map((row) => row.currency), ["CHF", "CHF"]);

  // Compare the archive's reader results directly so reader normalization cannot hide a case-sensitive check.
  const archived = readArchive([mt940.replaceAll("chf", "CHF"), mt940], (text) => {
    const statement = readBankText(text);
    if (text.includes("chf")) {
      statement.account!.currency = "chf";
      statement.transactions[0].currency = "chf";
    }
    return statement;
  });
  assert.equal(archived.transactions.length, 1);
});

test("an unknown CSV layout finds the Unit column with lowercase and mixed-case codes", () => {
  const text = [
    "Date;Amount;Description;Unit",
    "2026-04-03;-24,00;fee;chf",
    "2026-04-04;-10,00;tax;Chf",
    "2026-04-05;-5,00;fee;eur",
    "2026-04-06;-5,00;tax;EUR",
  ].join("\n");
  const layout = readBankText(text).needsLayout?.layout;
  assert.ok(layout);
  assert.equal(layout.columns.currency, 3);
  const payments = read(text, [layout]);
  assert.deepEqual(payments.map((row) => row.currency), ["CHF", "CHF", "EUR", "EUR"]);
  assert.deepEqual(payments.map((row) => row.description), ["fee", "tax", "fee", "tax"]);
  assert.equal(dashboards(payments).ledger.total.expense, 10);
  const upper = read(text.replaceAll(/;(chf|eur)$/gim, (code) => code.toUpperCase()), [layout]);
  assert.deepEqual(payments.map((row) => row.externalId), upper.map((row) => row.externalId));
  const withoutCodes = text.replaceAll(/;(chf|eur)$/gim, ";");
  assert.deepEqual(read(withoutCodes, [{ ...layout, currency: " chf " }]).map((row) => row.currency),
    ["CHF", "CHF", "CHF", "CHF"]);
});

test("an EUR repayment linked to an eur expense leaves €10 spending and €0 income", () => {
  const expense: SourcePayment = {
    id: "expense", externalId: "expense", date: "2026-04-03", amount: -30,
    currency: "eur", category: "Membership", description: "Fictional Club",
  };
  for (const currency of ["EUR", "eur", ""]) {
    const repayment: SourcePayment = {
      id: "repayment", externalId: "repayment", date: "2026-04-04", amount: 20, currency,
      category: "Pay", description: "Fictional repayment", paysBack: [{ payment: expense.id, amount: 20 }],
    };
    const { ledger } = dashboards([expense, repayment]);
    assert.equal(ledger.total.expense, 10, currency);
    assert.equal(ledger.total.income, 0, currency);
    assert.equal(ledger.transactions.find((row) => row.id === expense.id)?.paybackEligible, true);
  }
});

test("a stored eur debit pairs with a newly imported EUR credit on another account", () => {
  const debit = { date: "2026-04-03", amount: -40, account: "fictional-current", currency: "eur", description: "Umbuchung" };
  const [imported] = read(camtOf([["2026-04-03", "EUR", 40, "Fictional Club"]]));
  const credit = { ...imported, account: "fictional-savings", description: "Umbuchung" };
  const paired = [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }];
  assert.deepEqual(ownTransfers([debit, credit]), paired);
  assert.deepEqual(ownTransfers([{ ...debit, currency: "" }, credit]), paired);
  assert.deepEqual(ownTransfers([debit, { ...credit, currency: "chf" }]), [null, null]);
});

test("both CAMT readers use lowercase account currency as the fallback and normalize entry overrides", () => {
  const bookingDate = "2026-04-03";
  const text = camtOf([
    [bookingDate, null, -24, "Fictional Club"],
    [bookingDate, "eur", -10, "Fictional Workshop"],
  ], "chf");
  for (const reader of [readBankText, parseCamt]) {
    const file = reader(text);
    assert.equal(file.account?.currency, "CHF", reader.name);
    assert.deepEqual(file.transactions.map((row) => row.currency), ["CHF", "EUR"], reader.name);
    const upper = reader(text.replace("chf", "CHF").replace("eur", "EUR"));
    assert.deepEqual(file.transactions.map((row) => row.externalId), upper.transactions.map((row) => row.externalId), reader.name);
  }
  const { ledger } = dashboards(read(text));
  assert.equal(ledger.total.expense, 10);
});

test("receipt counting and matching use the same currency rules as payments", () => {
  const receipt: SourceReceipt = {
    id: "receipt", date: "2026-04-03", total: 24, currency: " eur ",
    method: "card", category: "Membership", shop: "Fictional Club", paymentId: null,
  };
  assert.equal(dashboards([], [receipt]).ledger.total.expense, 24);
  assert.equal(dashboards([], [{ ...receipt, currency: "chf" }]).ledger.total.expense, 0);
  assert.equal(matchReceipt(receipt, [{ id: "payment", date: receipt.date, currency: "EUR", amount: -24 }]).exact, "payment");
});

test("an identified PayPal FX set split by admission or today keeps only its actual EUR movement", () => {
  const raw = { Type: "General Currency Conversion", "Reference Txn ID": "purchase" };
  const purchase: SourcePayment = {
    id: "buy", externalId: "purchase", date: "2026-04-30", amount: -24, currency: "USD",
    category: "Membership", description: "Fictional shop", accountId: "wallet",
  };
  const eur = { ...purchase, id: "eur", externalId: "eur", date: "2026-05-01", amount: -20.01, currency: "EUR", category: "Transfer", raw };
  const usd = { ...eur, id: "usd", externalId: "usd", currency: "USD", amount: 24 };
  const unrelated = { ...eur, id: "unrelated", externalId: "unrelated", raw: {}, category: "Membership" };
  const phoneLedger = {
    transferContext: [purchase, eur, usd, unrelated].map((row) => ({ ...row, account: row.accountId, source: "paypal" as const })),
    accounts: [], importSpans: [], excludedPaymentIds: [],
  };
  const run = (today: string, transactions: SourcePayment[], excludedPaymentIds: string[] = []) =>
    buildDashboard(buildDashboardSource({ today, transactions, categories, phoneLedger: { ...phoneLedger, excludedPaymentIds } }));
  const before = run("2026-04-30", [purchase, eur, usd]);
  assert.equal(before.total.expense, 0);
  assert.equal(before.accounts!.latest.accountCount, 0);
  assert.deepEqual(before.transactions.map((row) => row.id), ["buy"]);
  const after = run("2026-05-02", [purchase, eur, usd]);
  assert.equal(after.byMonth["2026-04"].expense, 20.01);
  assert.equal(after.accounts!.months["2026-05"].paypalFoldingTimingCents, -2001);
  assert.equal(after.accounts!.months["2026-04"].paypalFoldingTimingCents, 2001);
  for (const [admitted, except] of [[[eur, usd], ["buy"]], [[purchase, eur], ["usd"]]] as const) {
    const split = run("2026-05-02", [...admitted, unrelated], [...except]);
    assert.equal(split.total.expense, 20.01, "no link is inferred for the unrelated equal booking");
    assert.equal(split.accounts!.months["2026-05"].bookedChangeCents, -4002);
    assert.equal(split.accounts!.months["2026-05"].paypalFoldingTimingCents, -2001);
    assert.equal(split.accounts!.months["2026-05"].ownTransfersCents, 0);
  }
  const futurePurchase = { ...purchase, date: "2026-05-02" };
  const splitByTomorrow = run("2026-05-01", [futurePurchase, eur, usd]);
  assert.equal(splitByTomorrow.total.expense, 0);
  assert.equal(splitByTomorrow.accounts!.months["2026-05"].paypalFoldingTimingCents, -2001);
});
