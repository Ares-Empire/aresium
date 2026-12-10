import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILT_IN_CATEGORIES, DEFAULT_CATEGORIES, buildDashboard, learn, ownTransfers, OWN_TRANSFERS, paypalTopUps, sortPayments, type TransferPayment } from "./index.js";
import { isPaypalBankLine, isPaypalFundingRow, saysOwnTransfer } from "./sorting/transfers.js";
import { buildDashboardSource } from "./source.js";

// Made-up payments as the readers produce them: VR Bank lines, PayPal export rows. Fictional shops and amounts; the
// accounts are plain keys, the IBANs textbook examples.
const all = [...DEFAULT_CATEGORIES, ...BUILT_IN_CATEGORIES];
const bank = (date: string, amount: number, counterparty: string | null, description = "", account = "giro"): TransferPayment =>
  ({ source: "bank", account, date, amount, currency: "EUR", counterparty, description });
const paypal = (date: string, amount: number, counterparty: string, description = counterparty): TransferPayment =>
  ({ source: "paypal", account: "paypal", date, amount, currency: "EUR", counterparty, description });
const sources = (payments: TransferPayment[], learned = {}) =>
  sortPayments(payments, { categories: all, learned }).map((r) => r.source === "structural" ? OWN_TRANSFERS : r.categoryId);

// ---- 1. PayPal's bank lines -----------------------------------------------------------------------------------

const bankPaypalLine = bank("2026-02-04", -18.9, "PayPal Europe S.a.r.l. et Cie S.C.A", "PP.4711.PP . Ihr Einkauf bei Märchenladen");
const paypalPurchase = paypal("2026-02-03", -18.9, "Märchenladen");

test("with PayPal export rows, the bank's PayPal line is an own transfer, before learned rules", () => {
  // The measured error: learning "Märchenladen → Clothes" from the PayPal row also sorted the bank line as Clothes.
  const learned = learn({}, paypalPurchase, "clothes");
  const results = sortPayments([bankPaypalLine, paypalPurchase], { categories: all, learned });
  assert.deepEqual(results, [{ categoryId: OWN_TRANSFERS, source: "structural" }, { categoryId: "clothes", source: "learned" }]);
  assert.deepEqual(ownTransfers([bankPaypalLine, paypalPurchase]), [{ rule: "paypal" }, null]);
});

test("without PayPal export rows nothing changes: the bank line is the only record of the purchase", () => {
  const learned = learn({}, paypalPurchase, "clothes");
  assert.deepEqual(sortPayments([bankPaypalLine], { categories: all, learned }), [{ categoryId: "clothes", source: "learned" }]);
  assert.deepEqual(sortPayments([bankPaypalLine], { categories: all }), [{ categoryId: null, source: null }]);
  assert.deepEqual(ownTransfers([bankPaypalLine, bank("2026-02-05", -3, "REWE Markt")]), [null, null]);
});

test("a shorter PayPal export covers only its date range plus three settlement days", () => {
  const bankLine = (date: string) => bank(date, -19, "PayPal Europe", "Ihr Einkauf bei REWE Markt");
  const exports = [paypal("2026-03-01", -19, "REWE Markt"), paypal("2026-03-31T00:00:00.000Z", -19, "REWE Markt")];
  const dates = ["2026-01-15", "2026-02-25", "2026-02-26", "2026-03-15", "2026-04-03", "2026-04-04", "2026-07-01"];
  const payments = [...dates.map(bankLine), ...exports];
  assert.deepEqual(ownTransfers(payments), [null, null, { rule: "paypal" }, { rule: "paypal" }, { rule: "paypal" }, null, null, null, null]);
  assert.deepEqual(sources(payments), ["groceries", "groceries", OWN_TRANSFERS, OWN_TRANSFERS, OWN_TRANSFERS,
    "groceries", "groceries", "groceries", "groceries"]);
  // Order, sign and whether the bank row is explicitly tagged do not alter the coverage.
  assert.deepEqual(ownTransfers([...payments].reverse()), [...ownTransfers(payments)].reverse());
  assert.deepEqual(ownTransfers([{ ...bankLine("2026-04-03"), amount: 19, source: undefined }, ...exports])[0], { rule: "paypal" });
  assert.equal(ownTransfers([{ ...bankLine("2026-04-04"), amount: 19 }, ...exports])[0], null);
});

test("a top-up is the bank's PayPal line out within the PayPal export's dates: the PayPal row is the purchase", () => {
  const payments = [
    bankPaypalLine, // the bank paying PayPal for the purchase below
    paypalPurchase, // the purchase itself, in PayPal's export
    bank("2026-02-05", 18.9, "PayPal Europe S.a.r.l. et Cie S.C.A", "PayPal Auszahlung"), // money back from PayPal
    bank("2026-02-05", -3.49, "REWE Markt", "Kartenzahlung"), // an ordinary bank payment
    paypal("2026-02-04", 18.9, "Märchenladen", "Bankgutschrift auf PayPal-Konto"), // PayPal's own funding row
    paypal("2026-02-06", -40, "", "Von Nutzer eingeleitete Abbuchung"), // PayPal's own withdrawal to the bank
    bank("2026-02-06", -7.5, "Paypalooza", "Kartenzahlung"), // a shop whose name only starts like PayPal
    bank("2026-04-01", -12, "PayPal Europe", "Ihr Einkauf bei Fiktivladen"), // outside the export's dates
  ];
  assert.deepEqual(paypalTopUps(payments), [true, false, false, false, false, false, false, false]);
  // Every top-up is one of rule 1's own transfers; the line outside the dates is not (it is the only record).
  const rules = ownTransfers(payments);
  paypalTopUps(payments).forEach((topUp, index) => { if (topUp) assert.deepEqual(rules[index], { rule: "paypal" }); });
  assert.equal(rules[7], null);
  // Without PayPal's export the bank line is the purchase, not a top-up; nor without a date or an amount.
  assert.deepEqual(paypalTopUps([bankPaypalLine]), [false]);
  assert.deepEqual(paypalTopUps([{ ...bankPaypalLine, date: undefined }, paypalPurchase]), [false, false]);
  assert.deepEqual(paypalTopUps([{ ...bankPaypalLine, amount: undefined }, paypalPurchase]), [false, false]);
  assert.deepEqual(paypalTopUps([]), []);
});

test("missing or invalid dates cannot establish PayPal bank coverage; its own funding still stands alone", () => {
  for (const date of [undefined, "not-a-date", "2026-02-30"]) {
    assert.equal(ownTransfers([{ ...bankPaypalLine, date }, paypalPurchase])[0], null);
    assert.equal(ownTransfers([bankPaypalLine, { ...paypalPurchase, date }])[0], null);
    const funding = { ...paypalPurchase, date, description: "Bank Deposit to PP Account" };
    assert.deepEqual(ownTransfers([funding]), [{ rule: "paypal" }]);
  }
  assert.deepEqual(ownTransfers([bankPaypalLine, { ...paypalPurchase, date: "bad" }, paypalPurchase]),
    [{ rule: "paypal" }, null, null]);
  assert.equal(ownTransfers([bank("2026-02-04", -19, "Paypalooza"), paypalPurchase])[0], null);
});

test("banks' ways of naming PayPal are recognised, in the counterparty or the text, either sign", () => {
  for (const line of [
    bank("2026-02-04", -10, "PayPal Europe S.a.r.l. et Cie S.C.A"),
    bank("2026-02-04", -10, "PayPal (Europe) S.a.r.l. et Cie, S.C.A.", "1234567890123 PP.4711.PP . Ihr Einkauf bei Bücherinsel"),
    bank("2026-02-04", -10, "PAYPAL *FOTOHAUS", "Kartenzahlung"),
    bank("2026-02-04", -10, "PayPal"),
    bank("2026-02-04", -10, null, "PayPal Europe S.a.r.l. et Cie S.C.A. PP.4711.PP . Ihr Einkauf bei Bücherinsel"),
    bank("2026-02-04", -10, "", "Lastschrift PAYPAL *STREAMINGDIENST 4029357733"),
    bank("2026-02-04", -10, "Kartenzahlung", "paypal (europe) s.a r.l. et cie"),
    bank("2026-02-06", 25, "PayPal Europe S.a.r.l. et Cie S.C.A", "Auszahlung von PayPal"),
    { source: undefined, counterparty: "PayPal Europe S.a.r.l. et Cie S.C.A" },
  ]) assert.equal(isPaypalBankLine(line), true, `${line.counterparty} / ${line.description}`);
});

test("shops and people that only mention PayPal, and PayPal's own rows, are not PayPal's bank lines", () => {
  for (const line of [
    bank("2026-02-04", -10, "Paypalooza GmbH"),
    bank("2026-02-04", 15, "Max Mustermann", "Geld zurück, PayPal ging nicht"),
    bank("2026-02-04", -10, "Fiktivbüro", "Rechnung 42, zahlbar per PayPal oder Überweisung"),
    paypal("2026-02-04", -10, "PayPal Europe S.a.r.l. et Cie S.C.A"),
    bank("2026-02-04", -10, null, ""),
  ]) assert.equal(isPaypalBankLine(line), false, `${line.counterparty} / ${line.description}`);
  assert.deepEqual(sources([bank("2026-02-04", -10, "Paypalooza GmbH"), paypalPurchase]), [null, null]);
});

// ---- PayPal's currency conversions (brief 34) -----------------------------------------------------------------

const conversionRows = (english = false, refund = false) => {
  const purchase = {
    source: "paypal" as const, account: "paypal", date: "2026-10-08", externalId: "PURCHASE", currency: "USD",
    amount: refund ? 28.5 : -28.5, counterparty: "Beispielshop", description: "Beispielshop",
    raw: english ? { Type: "Express Checkout Payment" } : { Typ: "PayPal Express-Zahlung" },
  };
  const raw = english
    ? { Type: "General Currency Conversion", "Reference Txn ID": "PURCHASE" }
    : { Typ: "Allgemeine Währungsumrechnung", "Zugehöriger Transaktionscode": "PURCHASE" };
  return [purchase,
    { ...purchase, externalId: "CONVERSION-USD", counterparty: "", description: "", amount: -purchase.amount, raw },
    { ...purchase, externalId: "CONVERSION-EUR", counterparty: "", description: "", currency: "EUR", amount: refund ? 25.7 : -25.7, raw },
  ];
};

test("both PayPal conversion rows are own transfers only when their foreign purchase and euro leg are present", () => {
  for (const english of [false, true]) for (const refund of [false, true]) {
    const rows = conversionRows(english, refund);
    assert.deepEqual(ownTransfers(rows), [null, { rule: "paypal-conversion" }, { rule: "paypal-conversion" }]);
    assert.deepEqual(sortPayments(rows, { categories: [] }), [
      { categoryId: null, source: null },
      { categoryId: "own-transfers", source: "structural" },
      { categoryId: "own-transfers", source: "structural" },
    ]);
    assert.deepEqual(ownTransfers(rows.slice(0, 2)), [null, null]); // missing euro leg
    assert.deepEqual(sortPayments(rows.slice(0, 2), { categories: all }), Array(2).fill({ categoryId: null, source: null }));
    assert.deepEqual(ownTransfers(rows.slice(1)), [null, null]); // missing purchase
    assert.deepEqual(ownTransfers([{ ...rows[0], externalId: "OTHER" }, ...rows.slice(1)]), [null, null, null]);
    assert.deepEqual(ownTransfers([{ ...rows[0], currency: "EUR" }, ...rows.slice(1)]), [null, null, null]);
    assert.deepEqual(ownTransfers([{ ...rows[0], externalId: undefined }, ...rows.slice(1)]), [null, null, null]);
    assert.deepEqual(ownTransfers([rows[0], rows[1], { ...rows[2], raw: {} }]), [null, null, null]);
    assert.deepEqual(ownTransfers([rows[0], rows[2]]), [null, { rule: "paypal-conversion" }]); // same as dashboard
  }
});

test("conversion classification leaves the dashboard unchanged, including the euro cost and refund", () => {
  for (const english of [false, true]) for (const refund of [false, true]) {
    const rows = conversionRows(english, refund);
    const categories = [
      { name: "Clothes", icon: "Shirt", color: "#123456", excludeFromTotals: false },
      { name: "Own transfers", icon: "ArrowLeftRight", color: "#123456", excludeFromTotals: true },
    ];
    const before = rows.map((p, i) => ({ ...p, id: p.externalId, category: i === 0 ? "Clothes" : null }));
    const sorted = sortPayments(rows, { categories: all });
    const after = before.map((p, i) => ({ ...p, category: sorted[i].source === "structural" ? "Own transfers" : p.category }));
    const build = (transactions: typeof before) => buildDashboardSource({ transactions, categories, today: "2026-10-30" });
    assert.deepEqual(build(after), build(before));
    assert.deepEqual(build(after).transactions.map((p) => [p.id, p.amount]), [["PURCHASE", refund ? 25.7 : -25.7]]);
  }
});

test("conversion rows keep their structural rule before learning and account pairing", () => {
  const rows = conversionRows().map((p, i) => i === 0 ? p : { ...p, counterparty: "Eigenes Konto" });
  const learned = learn({}, rows[1], "clothes");
  assert.equal(sortPayments(rows, { categories: all, learned })[1].source, "structural");
  const otherAccount = { ...rows[2], source: "bank" as const, account: "giro", externalId: "BANK", raw: {}, amount: 25.7 };
  assert.deepEqual(ownTransfers([...rows, otherAccount]), [null, { rule: "paypal-conversion" }, { rule: "paypal-conversion" }, null]);
  const funding = { ...rows[0], description: "Bankgutschrift auf PayPal-Konto" };
  assert.deepEqual(ownTransfers([funding, ...rows.slice(1)]), [{ rule: "paypal" }, null, null]);
});

test("PayPal's withdrawals to the bank are structural transfers regardless of status, sign or learning", () => {
  for (const description of ["Von Nutzer eingeleitete Abbuchung", "User Initiated Withdrawal", "General Withdrawal - Bank Account", "Manual Withdrawal"]) {
    for (const status of ["Abgeschlossen", "Entfernt", "Ausstehend", "Completed", "Removed", "Pending"]) for (const amount of [-37, 37]) {
      const payment = { ...paypal("2026-10-08", amount, "", description), raw: { Status: status } };
      const learned = learn({}, payment, "clothes");
      assert.deepEqual(ownTransfers([payment]), [{ rule: "paypal" }]);
      assert.deepEqual(sortPayments([payment], { categories: [], learned }), [{ categoryId: OWN_TRANSFERS, source: "structural" }]);
      assert.deepEqual(sortPayments([payment], { categories: all, learned }), [{ categoryId: OWN_TRANSFERS, source: "structural" }]);
      assert.deepEqual(ownTransfers([{ ...payment, source: "bank" }]), [null]);
    }
  }
  const out = { ...paypal("2026-10-08", -37, "Eigenes Konto", "Unrelated"), raw: { Type: "User Initiated Withdrawal" } };
  const into = bank("2026-10-08", 37, "Eigenes Konto", "Umbuchung");
  assert.deepEqual(ownTransfers([out, into]), [{ rule: "paypal" }, null]); // account pairing must not overwrite it
});

test("withdrawals sorted as own transfers count as neither spending nor income in the dashboard", () => {
  const payments = [
    ...["Completed", "Removed", "Pending"].flatMap((Status) => [-37, 37].map((amount) =>
      ({ ...paypal("2026-10-08", amount, "", "User Initiated Withdrawal"), raw: { Status } }))),
    bank("2026-10-08", 37, "PayPal Europe", "PayPal withdrawal"),
    bank("2026-10-09", -9, "Penny"),
  ];
  const sorted = sortPayments(payments, { categories: all });
  const categories = all.map((c) => ({ name: c.id, icon: "Tag", color: "#123456", excludeFromTotals: c.kind === "transfer" }));
  const source = buildDashboardSource({ transactions: payments.map((p, i) => ({
    ...p, id: `withdrawal-test-${i}`, externalId: `withdrawal-test-${i}`, amount: p.amount!, date: p.date!, currency: p.currency!,
    description: p.description!, category: sorted[i].categoryId,
  })), categories, today: "2026-10-30" });
  assert.equal(source.categories.find((c) => c.name === OWN_TRANSFERS)?.kind, "transfer");
  const dashboard = buildDashboard(source);
  assert.equal(dashboard.total.expense, 9);
  assert.equal(dashboard.total.income, 0);
  assert.deepEqual(dashboard.overview.expense, [9]);
  assert.deepEqual(dashboard.overview.income, [0]);
  assert.ok(dashboard.transactions.slice(0, -1).every((p) => p.incomeBuckets.length === 0));
});

// ---- 2. Between accounts --------------------------------------------------------------------------------------

const GIRO = "DE89370400440532013000";
const TAGESGELD = "DE02120300000000202051";
const FRIEND = "DE75512108001245126199";
// A bank line on an account whose IBAN is known, with the other party's IBAN as the readers give it.
const ibanLine = (date: string, amount: number, account: "giro" | "tagesgeld" | "karte", accountIban: string | null,
  counterparty: string | null, description: string, counterpartyIban?: string): TransferPayment =>
  ({ ...bank(date, amount, counterparty, description, account), accountIban, ...(counterpartyIban ? { counterpartyIban } : {}) });

function countedExpense(payments: TransferPayment[], today: string): number {
  const results = sortPayments(payments, { categories: all });
  const categories = all.map((c) => ({ name: c.id, icon: "Tag", color: "#123456", excludeFromTotals: c.kind === "transfer" }));
  const source = buildDashboardSource({ transactions: payments.map((p, i) => ({
    id: String(i), externalId: String(i), category: results[i].categoryId,
    date: p.date!, amount: p.amount!, currency: p.currency!, description: p.description!,
  })), categories, today });
  return buildDashboard(source).total.expense;
}

test("equal amounts alone do not pair: an unrelated 20.00 purchase and a friend's 20.00 stay what they are", () => {
  const payments = [
    ibanLine("2026-03-06", -20, "giro", GIRO, "Fiktiv Pizzeria", "Kartenzahlung"),
    ibanLine("2026-03-07", 20, "tagesgeld", TAGESGELD, "Max Mustermann", "Pizza von gestern", FRIEND),
  ];
  assert.deepEqual(ownTransfers(payments), [null, null]);
  assert.ok(sortPayments(payments, { categories: all }).every((r) => r.source !== "structural")); // left to the other rules
  // The friend's IBAN is not one of the person's accounts, and only one side saying "Umbuchung" is no proof either.
  assert.deepEqual(ownTransfers([{ ...payments[0], counterpartyIban: FRIEND }, payments[1]]), [null, null]);
  assert.deepEqual(ownTransfers([{ ...payments[0], description: "Umbuchung" }, payments[1]]), [null, null]);
});

test("a Girokonto → Tagesgeld move pairs when one side names the other account's IBAN, either way round", () => {
  const out = ibanLine("2026-03-01", -500, "giro", GIRO, "Alex Tagesgeld", "Sparen", TAGESGELD);
  const into = ibanLine("2026-03-02", 500, "tagesgeld", TAGESGELD, "Girokonto", "Gutschrift");
  const groceries = ibanLine("2026-03-02", -42.5, "giro", GIRO, "REWE Markt GmbH", "");
  assert.deepEqual(ownTransfers([out, into, groceries]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }, null]);
  assert.deepEqual(sources([out, into, groceries]), [OWN_TRANSFERS, OWN_TRANSFERS, "groceries"]);
  // Only the incoming side names the giro account; the IBAN as a reader may print it, with spaces and in lower case.
  const plainOut = { ...out, counterpartyIban: undefined };
  const namedIn = { ...into, counterpartyIban: "de89 3704 0044 0532 0130 00" };
  assert.deepEqual(ownTransfers([plainOut, namedIn]).map((r) => r?.rule ?? null), ["accounts", "accounts"]);
  // An account key that is the IBAN itself needs no accountIban.
  const byKey = [{ ...out, account: GIRO, accountIban: null }, { ...into, account: TAGESGELD, accountIban: null }];
  assert.deepEqual(ownTransfers(byKey).map((r) => r?.rule ?? null), ["accounts", "accounts"]);
  // Without the account's IBAN there is nothing to compare with.
  assert.deepEqual(ownTransfers([out, { ...into, accountIban: null }]), [null, null]);
});

for (const amount of [-400, 400]) {
  test(`an account without its own IBAN pairs with the giro when it books ${amount} EUR`, () => {
    const date = "2026-05-04";
    const giro = ibanLine(date, -amount, "giro", GIRO, null, "Fiktive Buchung", TAGESGELD);
    const broker = ibanLine(date, amount, "tagesgeld", null, null, "Fiktive Buchung", GIRO);
    for (const payments of [[giro, broker], [broker, giro]]) {
      assert.deepEqual(ownTransfers(payments), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
      assert.deepEqual(sources(payments), [OWN_TRANSFERS, OWN_TRANSFERS]);
    }
  });
}

for (const { name, debitKind, sameDay } of [
  { name: "a Monday insurance debit", debitKind: "insurance", sameDay: false },
  { name: "an insurance debit listed first on the day of an instant transfer", debitKind: "insurance", sameDay: true },
  { name: "a cash withdrawal with no counterparty IBAN", debitKind: "cash", sameDay: false },
]) {
  test(`a transfer with mutual IBANs leaves ${name} in counted spending`, () => {
    const friday = "2026-05-01", monday = "2026-05-04";
    const out = ibanLine(sameDay ? monday : friday, -100, "giro", GIRO, null, "Sparen", TAGESGELD);
    const debit = debitKind === "insurance"
      ? ibanLine(monday, -100, "giro", GIRO, "Fiktiv Versicherung", "Beitrag", FRIEND)
      : ibanLine(monday, -100, "giro", GIRO, "Fiktiv Geldautomat", "Bargeldauszahlung");
    const into = ibanLine(monday, 100, "tagesgeld", TAGESGELD, null, "Sparen", GIRO);
    const payments = sameDay ? [debit, out, into] : [out, debit, into];
    assert.equal(countedExpense(payments, monday), 100);
    const debitIndex = payments.indexOf(debit);
    assert.equal(ownTransfers(payments)[debitIndex], null);
    assert.deepEqual(ownTransfers(payments)[2], { rule: "accounts", pairedWith: payments.indexOf(out) });
  });
}

test("two own-transfer texts still prove a pair with a contradictory IBAN", () => {
  const out = ibanLine("2026-05-04", -100, "giro", GIRO, null, "Umbuchung", FRIEND);
  const into = ibanLine("2026-05-04", 100, "tagesgeld", TAGESGELD, null, "Umbuchung", GIRO);
  const pair = [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }];
  assert.deepEqual(ownTransfers([out, into]), pair);
  const third = ibanLine("2026-05-04", -20, "karte", FRIEND, null, "Fiktive Buchung");
  assert.deepEqual(ownTransfers([out, { ...into, accountIban: null }, third]), [...pair, null]);
});

for (const { name, counterparty, description } of [
  { name: "cash withdrawal", counterparty: "Fiktiv Bank Geldautomat", description: "Bargeldauszahlung" },
  { name: "card payment", counterparty: "REWE Markt", description: "Kartenzahlung" },
]) {
  test(`a closer savings debit naming a collection IBAN pairs ahead of an equal ${name} without an IBAN`, () => {
    const first = "2024-10-01", third = "2024-10-03";
    const out = ibanLine(first, -200, "giro", GIRO, "Fiktive Sparbank", "Einzug Sparplan", FRIEND);
    const into = ibanLine(first, 200, "tagesgeld", TAGESGELD, null, "Sparrate", GIRO);
    const debit = ibanLine(third, -200, "giro", GIRO, counterparty, description);
    const payments = [out, into, debit];
    assert.equal(countedExpense(payments, third), 200);
    assert.deepEqual(ownTransfers(payments), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }, null]);
  });
}

test("a savings credit naming the giro's old IBAN still pairs when the giro names savings", () => {
  const debit = ibanLine("2026-05-04", -400, "giro", GIRO, null, "Sparen", TAGESGELD);
  const credit = ibanLine("2026-05-04", 400, "tagesgeld", TAGESGELD, null, "Sparen", FRIEND);
  assert.deepEqual(ownTransfers([debit, credit]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
});

test("savings pairs with an old giro export without its own IBAN and a new export with it", () => {
  const oldDebit = { ...ibanLine("2024-05-04", -400, "giro", null, null, "Sparen", TAGESGELD), account: "old-giro" };
  const oldCredit = ibanLine("2024-05-04", 400, "tagesgeld", TAGESGELD, null, "Sparen", GIRO);
  const debit = ibanLine("2026-05-04", -400, "giro", GIRO, null, "Sparen", TAGESGELD);
  const credit = ibanLine("2026-05-04", 400, "tagesgeld", TAGESGELD, null, "Sparen", GIRO);
  assert.deepEqual(ownTransfers([oldDebit, oldCredit, debit, credit]), [
    { rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 },
    { rule: "accounts", pairedWith: 3 }, { rule: "accounts", pairedWith: 2 },
  ]);
});

test("a savings direct debit can pair when its outgoing side names the bank's collection IBAN", () => {
  const debit = ibanLine("2026-05-04", -400, "giro", GIRO, "Fiktive Sparbank", "Einzug Sparplan", FRIEND);
  const credit = ibanLine("2026-05-04", 400, "tagesgeld", TAGESGELD, null, "Sparplan", GIRO);
  assert.deepEqual(ownTransfers([debit, credit]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
});

test("when the savings IBAN is unknown, the nearest equal debit pairs and only 100 EUR counts as spending", () => {
  const friday = "2026-05-01", monday = "2026-05-04";
  const fridayTransfer = ibanLine(friday, -100, "giro", GIRO, null, "Sparen", TAGESGELD);
  const insurer = ibanLine(monday, -100, "giro", GIRO, "Fiktiv Versicherung", "Beitrag", FRIEND);
  const savings = ibanLine(monday, 100, "tagesgeld", null, null, "Sparen", GIRO);
  const payments = [fridayTransfer, insurer, savings];
  assert.deepEqual(ownTransfers(payments), [null, { rule: "accounts", pairedWith: 2 }, { rule: "accounts", pairedWith: 1 }]);
  assert.equal(countedExpense(payments, monday), 100);
});

test("two own-transfer texts can prove a pair when one supplied IBAN is unverifiable", () => {
  const date = "2026-05-04";
  const out = ibanLine(date, -100, "giro", GIRO, null, "Umbuchung", TAGESGELD);
  const into = ibanLine(date, 100, "tagesgeld", null, null, "Übertrag");
  assert.deepEqual(ownTransfers([out, into]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
  assert.deepEqual(ownTransfers([out, { ...into, description: "Gutschrift" }]), [null, null]);
});

test("a self IBAN is missing evidence, so two own-transfer texts can still pair", () => {
  const out = ibanLine("2026-05-04", -100, "giro", GIRO, null, "Umbuchung", "de89 3704 0044 0532 0130 00");
  const into = ibanLine("2026-05-04", 100, "tagesgeld", TAGESGELD, null, "Übertrag vom Girokonto", TAGESGELD);
  assert.deepEqual(ownTransfers([out, into]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
});

test("card bills with only an IBAN stay in spending even within the card statement's dates", () => {
  const bills = [9, 10, 15, 20, 21].map((day) =>
    ibanLine(`2026-05-${day < 10 ? "0" : ""}${day}`, -600, "giro", GIRO, "Fiktiv Karte", "Kartenabrechnung", TAGESGELD));
  const card = [
    ibanLine("2026-05-10", -27, "karte", null, "Fiktiv Markt", "Kartenzahlung"),
    ibanLine("2026-05-20", -68, "karte", TAGESGELD, "Fiktiv Hotel", "Kartenzahlung"),
  ];
  assert.deepEqual(ownTransfers([...bills, ...card]), Array(7).fill(null));
});

test("monthly rent debits between two imported joint-account files stay in spending", () => {
  const shares = ["01", "02", "03", "04", "05", "06"].map((month) =>
    ibanLine(`2026-${month}-02`, -900, "giro", GIRO, "Fiktives Gemeinschaftskonto", "Mietanteil", TAGESGELD));
  const joint = ["01", "06"].flatMap((month) => [
    ibanLine(`2026-${month}-01`, -1500, "tagesgeld", TAGESGELD, "Fiktiv Hausverwaltung", "Miete", FRIEND),
    ibanLine(`2026-${month}-02`, 900, "tagesgeld", TAGESGELD, null, "Mietanteil", GIRO),
  ]);
  assert.deepEqual(sources([...shares, ...joint], learn({}, shares[0], "rent")).slice(0, shares.length),
    [OWN_TRANSFERS, "rent", "rent", "rent", "rent", OWN_TRANSFERS]);
  assert.equal(countedExpense([...shares, ...joint], "2026-06-02"), 6600);
});

test("outside the other account's coverage, incoming IBANs still prove transfers and outgoing rent follows learning", () => {
  const rent = ibanLine("2026-02-01", -900, "giro", GIRO, "Fiktives Gemeinschaftskonto", "Mietanteil", TAGESGELD);
  const refund = ibanLine("2026-03-01", 145, "giro", GIRO, "Fiktive Haushaltskasse", "Erstattung", TAGESGELD);
  const later = ibanLine("2026-05-01", -850, "tagesgeld", TAGESGELD, "Fiktiv Hausverwaltung", "Miete", FRIEND);
  const results = sortPayments([rent, refund, later], { categories: all, learned: learn({}, rent, "rent") });
  assert.deepEqual(results.slice(0, 2), [
    { categoryId: "rent", source: "learned" }, { categoryId: OWN_TRANSFERS, source: "structural" },
  ]);
});

test("a learned rent share overrides an IBAN-only credit but a paired credit stays structural", () => {
  const january = ibanLine("2026-01-02", 750, "giro", GIRO, "Fiktiv Partner", "Hälfte Miete", TAGESGELD);
  const february = { ...january, date: "2026-02-02" };
  const debit = { ...ibanLine("2026-01-02", -750, "tagesgeld", TAGESGELD, null, "Hälfte Miete", GIRO), account: "partner" };
  const payments = [january, february, debit];
  assert.deepEqual(ownTransfers(payments), [
    { rule: "accounts", pairedWith: 2 }, { rule: "account-iban" }, { rule: "accounts", pairedWith: 0 },
  ]);
  const learned = learn({}, february, "rent");
  assert.deepEqual(sortPayments(payments, { categories: all, learned }), [
    { categoryId: OWN_TRANSFERS, source: "structural" }, { categoryId: "rent", source: "learned" },
    { categoryId: OWN_TRANSFERS, source: "structural" },
  ]);
  assert.deepEqual(sources(payments), [OWN_TRANSFERS, OWN_TRANSFERS, OWN_TRANSFERS]);
});

test("both sides' own words are proof too: Umbuchung, Übertrag, Kontoübertrag, eigenes Konto, own account", () => {
  for (const [a, b] of [
    ["Umbuchung", "Umbuchung"], ["Übertrag auf Tagesgeld", "Übertrag vom Girokonto"], ["Eigenübertrag", "KONTOUEBERTRAG"],
    ["Überweisung auf eigenes Konto", "Gutschrift vom eigenen Konto"], ["Transfer to own account", "Own account transfer"],
  ]) {
    const pair = [bank("2026-03-04", -75, null, a, "giro"), bank("2026-03-04", 75, null, b, "tagesgeld")];
    assert.deepEqual(ownTransfers(pair).map((r) => r?.rule ?? null), ["accounts", "accounts"], `${a} / ${b}`);
  }
  for (const text of ["Übertragung Kundendaten", "Datenübertrag GmbH", "Kontoauszug", "Konto 4711", "Account fee"]) {
    assert.equal(saysOwnTransfer({ description: text }), false, text);
  }
  assert.equal(saysOwnTransfer({ counterparty: "Eigenes Konto", description: "Sparrate" }), true);
  assert.equal(saysOwnTransfer({ bookingText: "UMBUCHUNG" }), true);
  assert.equal(saysOwnTransfer({ description: "Übertrag" }), true); // a decomposed Ü
});

test("two equal moves on one day pair one-to-one; each payment pairs at most once", () => {
  const payments = [
    ibanLine("2026-03-05", -250, "giro", GIRO, "Tagesgeld", "Sparen", TAGESGELD),
    ibanLine("2026-03-05", -250, "giro", GIRO, "Tagesgeld", "Sparen", TAGESGELD),
    ibanLine("2026-03-05", 250, "tagesgeld", TAGESGELD, "Girokonto", "Einzahlung"),
    ibanLine("2026-03-05", 250, "tagesgeld", TAGESGELD, "Girokonto", "Einzahlung"),
    ibanLine("2026-03-05", 250, "tagesgeld", TAGESGELD, "Girokonto", "Einzahlung"), // a third with no partner left
  ];
  assert.deepEqual(ownTransfers(payments), [
    { rule: "accounts", pairedWith: 2 }, { rule: "accounts", pairedWith: 3 },
    { rule: "accounts", pairedWith: 0 }, { rule: "accounts", pairedWith: 1 }, null,
  ]);
});

test("the closest dates pair first; exactly three days apart still pairs", () => {
  const payments = [
    bank("2026-03-10", -100, null, "Übertrag", "giro"),
    bank("2026-03-13", 100, null, "Übertrag", "tagesgeld"), // three days after
    bank("2026-03-11", 100, null, "Übertrag", "tagesgeld"), // one day after: wins
    bank("2026-03-16", -100, null, "Übertrag", "giro"), // three days after the 13th: pairs with it
  ];
  assert.deepEqual(ownTransfers(payments), [
    { rule: "accounts", pairedWith: 2 }, { rule: "accounts", pairedWith: 3 },
    { rule: "accounts", pairedWith: 0 }, { rule: "accounts", pairedWith: 1 },
  ]);
  // Across a month's end, with the server's timestamps and plain dates mixed.
  assert.deepEqual(ownTransfers([
    { ...bank("2026-02-27T00:00:00.000Z", -60, null, "Umbuchung", "giro") }, bank("2026-03-02", 60, null, "Umbuchung", "tagesgeld"),
  ]).map((r) => r?.rule ?? null), ["accounts", "accounts"]);
});

test("near-matches do not pair even with proof: four days, one cent, one account, the same sign, another currency, no account", () => {
  const out = bank("2026-03-10", -80, null, "Umbuchung", "giro");
  for (const partner of [
    bank("2026-03-14", 80, null, "Umbuchung", "tagesgeld"), // four days later
    bank("2026-03-06", 80, null, "Umbuchung", "tagesgeld"), // four days earlier
    bank("2026-03-10", 80.01, null, "Umbuchung", "tagesgeld"), // one cent more
    bank("2026-03-10", 80, null, "Umbuchung", "giro"), // back on the same account
    bank("2026-03-10", -80, null, "Umbuchung", "tagesgeld"), // the same sign
    { ...bank("2026-03-10", 80, null, "Umbuchung", "karte"), currency: "USD" }, // another currency
    { ...bank("2026-03-10", 80, null, "Umbuchung"), account: null }, // no account known
  ]) assert.deepEqual(ownTransfers([out, partner]), [null, null], JSON.stringify(partner));
  // Payments without amount or date never pair, and amounts of zero have no direction.
  assert.deepEqual(ownTransfers([{ account: "giro", amount: -5, description: "Umbuchung" }, { account: "karte", amount: 5, description: "Umbuchung" }]), [null, null]);
  assert.deepEqual(ownTransfers([bank("2026-03-10", 0, "", "Umbuchung", "giro"), bank("2026-03-10", -0, "", "Umbuchung", "karte")]), [null, null]);
});

test("one account only: nothing pairs", () => {
  assert.deepEqual(ownTransfers([bank("2026-03-10", -20, "Max Mustermann", "Pizza"), bank("2026-03-11", 20, "Max Mustermann", "Pizza zurück")]), [null, null]);
  assert.deepEqual(ownTransfers([bank("2026-03-10", -20, null, "Umbuchung"), bank("2026-03-11", 20, null, "Umbuchung")]), [null, null]);
});

test("PayPal's funding rows are own transfers by themselves, German and English, so they cannot pair with a stranger", () => {
  const payments = [
    bank("2026-03-03", -18.9, "PayPal Europe S.a.r.l. et Cie S.C.A", "PP.4711.PP . Ihr Einkauf bei Märchenladen"),
    paypal("2026-03-03", -18.9, "Märchenladen"),
    paypal("2026-03-03", 18.9, "Märchenladen", "Bankgutschrift auf PayPal-Konto"),
    bank("2026-03-04", -18.9, "Fiktivbüro", "Rechnung 17", "karte"),
  ];
  assert.deepEqual(ownTransfers(payments), [{ rule: "paypal" }, null, { rule: "paypal" }, null]);
  // Learning the shop from the purchase does not pull the funding row (which PayPal names after the shop) along.
  assert.deepEqual(sources(payments, learn({}, payments[1], "clothes")), [OWN_TRANSFERS, "clothes", OWN_TRANSFERS, null]);
  // English exports: the type in the description, or only in the original row when PayPal filled in the shop.
  for (const row of [
    paypal("2026-03-03", 18.9, "", "Bank Deposit to PP Account "),
    { ...paypal("2026-03-03", 18.9, "Fiktiv Online Shop"), raw: { Type: "General Card Deposit" } },
    { ...paypal("2026-03-03", 18.9, "Fiktiv Online Shop"), raw: { Description: "General Credit Card Deposit" } },
  ]) assert.deepEqual(ownTransfers([row]), [{ rule: "paypal" }], JSON.stringify(row));
  // A bank line with the same words is not PayPal's export, and PayPal's purchases are not funding.
  assert.equal(isPaypalFundingRow(bank("2026-03-03", 18.9, null, "Bankgutschrift auf PayPal-Konto")), false);
  assert.equal(isPaypalFundingRow({ ...paypal("2026-03-03", -18.9, "Fiktiv Online Shop"), raw: { Type: "Express Checkout Payment" } }), false);
});

test("structural results use the built-in category even when the person's list is empty", () => {
  const payments = [bank("2026-03-01", -500, null, "Umbuchung", "giro"), bank("2026-03-01", 500, null, "Umbuchung", "tagesgeld")];
  assert.deepEqual(sortPayments(payments, { categories: [] }), [
    { categoryId: OWN_TRANSFERS, source: "structural" }, { categoryId: OWN_TRANSFERS, source: "structural" },
  ]);
});

test("phone coverage uses separate included spans and settlement edges across sorting and display", () => {
  const span = (firstDay: string, lastDay: string, isIncluded = true) =>
    ({ accountId: "paypal", source: "paypal" as const, firstDay, lastDay, isIncluded });
  const phoneCoverage = { today: "2026-04-15", importSpans: [
    span("2026-01-03", "2026-01-18"), span("2026-01-13", "2026-01-20"),
    span("2026-02-01", "2026-02-28", false), span("2026-04-01", "2026-04-30"),
  ] };
  const rows = ["2026-01-23", "2026-01-24", "2026-02-14", "2026-03-15", "2026-03-29", "2026-04-16"]
    .map((date) => bank(date, -62, "PayPal Europe"));
  const expected = [true, false, false, false, true, false];
  assert.deepEqual(paypalTopUps(rows, phoneCoverage), expected);
  assert.deepEqual(ownTransfers(rows, phoneCoverage).map(Boolean), expected);
  assert.deepEqual(sortPayments(rows, { categories: all, phoneCoverage }).map((r) => r.categoryId === OWN_TRANSFERS), expected);
  assert.deepEqual(paypalTopUps([...rows, paypalPurchase], { ...phoneCoverage, importSpans: [] }), Array(7).fill(false));
});

test("€62 spends from the PayPal purchase or the bank debit as imports change, preserving protected choices and pairs", () => {
  const context = [
    { ...bank("2026-02-03", -62, "PayPal Europe"), id: "bank" },
    { ...paypal("2026-02-03", -62, "Fictional shop"), id: "purchase" },
    { ...paypal("2026-02-03", 62, "", "Bank Deposit to PP Account"), id: "funding" },
  ];
  const own = { id: OWN_TRANSFERS, name: "Umbuchungen", icon: "Repeat", color: "#123456", excludeFromTotals: true };
  const categories = [own, { id: "food", name: "Food", icon: "Tag", color: "#123456", excludeFromTotals: false }];
  const transactions = context.map((r) => ({
    ...r, accountId: r.account!, date: r.date!, amount: r.amount!, currency: "EUR", externalId: r.id, description: r.description!,
    category: r.id === "purchase" ? "Food" : own.name, categorySource: "structural",
  }));
  const span = (included: boolean) => ({
    firstDay: "2026-02-03", lastDay: "2026-02-03", isIncluded: included, source: "paypal" as const, accountId: "paypal",
  });
  const pairingContext = (peer: typeof context[number]) =>
    [{ ...context[0], bookingText: "own account" }, context[1], { ...peer, bookingText: "own account" }];
  function build(included: boolean, source = "structural", transferContext = context) {
    return buildDashboard(buildDashboardSource({
      today: "2026-02-08", categories,
      transactions: (included ? transactions : transactions.slice(0, 1))
        .map((row) => row.id === "bank" ? { ...row, categorySource: source } : row),
      phoneLedger: {
        importSpans: [span(included)],
        excludedPaymentIds: included ? [] : ["purchase", "funding"], accounts: [],
        transferContext,
      },
    }));
  }
  const both = build(true);
  assert.equal(both.total.expense, 62);
  assert.deepEqual(both.transactions.map((row) => [row.id, row.paypalTopUp]), [["bank", true], ["purchase", undefined]]);
  assert.equal(both.accounts!.months["2026-02"].bookedChangeCents, -6200);
  assert.equal(both.accounts!.months["2026-02"].ownTransfersCents, 0);
  assert.equal(both.accounts!.months["2026-02"].notCountedGrossCents, 12400);
  const leftOut = build(false);
  assert.equal(leftOut.total.expense, 62);
  assert.deepEqual(leftOut.categoryChangedPaymentIds, ["bank"]);
  assert.deepEqual(leftOut.transactions.map((row) => [row.id, row.categoryName, row.paypalTopUp]),
    [["bank", "Uncategorised", undefined]]);
  assert.equal(leftOut.accounts!.months["2026-02"].bookedChangeCents, -6200);
  for (const source of ["manual", "single", "receipt"]) {
    assert.equal(build(false, source).total.expense, 0);
    assert.deepEqual(build(false, source).categoryChangedPaymentIds, []);
  }
  for (const omittedPeer of [context[2], { ...context[2], description: "Fictional refund" }]) {
    const rows = pairingContext(omittedPeer);
    assert.deepEqual(ownTransfers(rows)[0], { rule: "accounts", pairedWith: 2 });
    const phoneCoverage = { today: "2026-02-08", importSpans: [span(false)] };
    assert.equal(sortPayments(rows, { categories: all, phoneCoverage })[0].categoryId, null);
    const omitted = build(false, "structural", rows);
    assert.equal(omitted.total.expense, 62);
    assert.equal(omitted.accounts!.months["2026-02"].bookedChangeCents, -6200);
    assert.deepEqual(omitted.categoryChangedPaymentIds, ["bank"]);
  }
  const bankPeer = { ...bank("2026-02-03", 62, "Fictional bank", "", "other-bank"), id: "other-bank" };
  const paired = build(false, "structural", pairingContext(bankPeer));
  assert.equal(paired.total.expense, 0);
  assert.deepEqual(paired.categoryChangedPaymentIds, []);
});
