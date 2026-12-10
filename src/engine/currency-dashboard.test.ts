import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDashboard, buildDashboardSource, buildLedgerDashboard, readBankText } from "./index.js";
import type { SourcePayment } from "./source.js";

const categories = [
  { name: "Membership", icon: "Tag", color: "#123456", excludeFromTotals: false },
  { name: "Pay", icon: "Tag", color: "#123456", excludeFromTotals: false },
];

const bankBookings = [
  ["2026-01-03", "EUR", -24, "Fictional Club"],
  ["2026-02-03", "EUR", -24, "Fictional Club"],
  ["2026-03-03", "EUR", -24, "Fictional Club"],
  ["2026-04-03", "GBP", -24, "Fictional Club"],
  ["2026-04-05", "EUR", 100, "Fictional Works"],
] as const;
type Booking = readonly [date: string, currency: string, amount: number, name: string];
const camtOf = (bookings: readonly Booking[]) => `<Document><BkToCstmrStmt><Stmt><Acct><Ccy>EUR</Ccy></Acct>
  ${bookings.map(([date, currency, amount, name]) => `<Ntry>
    <Amt Ccy="${currency}">${Math.abs(amount)}</Amt><CdtDbtInd>${amount < 0 ? "DBIT" : "CRDT"}</CdtDbtInd>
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

function read(text: string): SourcePayment[] {
  const file = readBankText(text);
  assert.equal(file.needsLayout, undefined);
  return file.transactions.map((row) => ({
    ...row, id: row.externalId, date: row.bookingDate, amount: Number(row.amount),
    balance: row.balance == null ? null : Number(row.balance), category: row.amount.startsWith("-") ? "Membership" : "Pay",
  }));
}

function dashboards(transactions: SourcePayment[]) {
  const today = "2026-05-01";
  const source = buildDashboardSource({ transactions, categories, today, receipts: [] });
  return { plain: buildDashboard(source), ledger: buildLedgerDashboard(source, transactions, undefined, today) };
}

function checkExcluded(transactions: SourcePayment[], currency: string) {
  const payment = transactions.find((row) => row.currency === currency)!;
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
    assert.deepEqual(payments.map((row) => row.currency), bankBookings.map(([, currency]) => currency));
    checkExcluded(payments, "GBP");
  });
}

test("PayPal counts a foreign purchase only when it has a euro leg", () => {
  const header = "Datum,Name,Typ,Währung,Brutto,Netto,Transaktionscode,Auswirkung auf Guthaben,Zugehöriger Transaktionscode";
  const purchase = "03.04.2026,Fictional Club,PayPal Express-Zahlung,USD,-24,-24,FICTIONAL-USD,Debit,";
  const conversion = "03.04.2026,,Allgemeine Währungsumrechnung,EUR,-20,-20,FICTIONAL-EUR,Debit,FICTIONAL-USD";
  const euroPayments = read(csv).filter((row) => row.currency === "EUR");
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
  const { ledger } = dashboards(read([header, purchase, conversion].join("\n")));
  const paid = ledger.transactions.find((row) => row.id === "FICTIONAL-USD")!;
  assert.equal(paid.amount, -20);
  assert.equal(paid.uncountedCurrency, undefined);
  assert.equal(ledger.byMonth["2026-04"].expense, 20);
});

test("foreign income leaves category sides, regular income and the range averaged in euros alone", () => {
  const euroPayments = read(csv).filter((row) => row.currency === "EUR");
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
