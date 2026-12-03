import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bankFixtures } from "../../scripts/bank-fixtures.js";
import { DEFAULT_CATEGORIES, learn, readBankFile, sortPayments, type BankFile } from "./index.js";
import type { LocalPlacesData } from "./sorting/local-places.js";
import { tradeRepublicRow } from "./sorting/trade-republic.js";

const fixture = (name: string) => readFile(new URL(`fixtures/banks/${name}`, import.meta.url));
const read = async (name: string) => readBankFile(await fixture(name));
const bytes = await fixture("trade-republic.csv");
const file = readBankFile(bytes);
const payments = (file: BankFile) => file.transactions.map((row) => ({
  ...row, account: "trade-republic", accountIban: file.account?.iban,
  source: "bank" as const, amount: Number(row.amount), date: row.bookingDate,
}));
const rows = new Map(payments(file).map((row) => [row.externalId, row]));
const payment = (id: string) => rows.get(`fictional-tr-${id}`)!;
const categories = DEFAULT_CATEGORIES;
const unsorted = { categoryId: null, source: null };
const localPlaces: LocalPlacesData = {
  version: 1, attribution: "test", source: "fictional", dataDate: "2026-01-01",
  categories: ["eating-out"], towns: [], rows: [["quarzfunken", 0, []]],
};

test("Trade Republic purchases and sales sort as investments even when a security is named like a shop", () => {
  const trades = ["buy-zalando", "buy-telekom", "buy-netflix", "sell", "private-buy", "private-sell", "maturity", "redemption"].map(payment);
  const learned = learn({}, trades[0], "clothes");
  assert.deepEqual(sortPayments(trades, { categories, learned }), trades.map(() => ({
    categoryId: "savings-investing", source: "starter",
  })));
  assert.equal(trades[0].amount, -29);
  assert.equal(categories.find((c) => c.id === "savings-investing")?.kind, "transfer");
});

test("a trade without an enabled investment category stays unsorted, even with a learned shop rule", () => {
  const trade = payment("buy-zalando");
  const withoutInvesting = categories.filter((c) => c.id !== "savings-investing");
  assert.deepEqual(sortPayments([trade], { categories: withoutInvesting, learned: learn({}, trade, "clothes") }), [unsorted]);
});

test("Trade Republic fees sort as fees from the bank type, including the card order fee", () => {
  assert.deepEqual(sortPayments(["card-fee", "fee"].map(payment), { categories }), [
    { categoryId: "fees", source: "starter" }, { categoryId: "fees", source: "starter" },
  ]);
});

test("Trade Republic interest and dividends sort as income using both export variants", async () => {
  const semicolon = { ...payments(await read("trade-republic.semicolon.csv"))[0], source: undefined };
  const income = [...["interest", "dividend", "distribution", "dividend-equivalent"].map(payment), semicolon];
  assert.deepEqual(sortPayments(income, { categories }), income.map(() => ({
    categoryId: "interest-dividends", source: "starter",
  })));
  assert.equal(payment("interest").amount, 3.25);
});

test("a learned Trade Republic interest category wins over the booking type", () => {
  const interest = payment("interest");
  const learned = learn({}, interest, "other-income");
  for (const chosen of [categories, categories.filter((c) => c.id !== "interest-dividends")]) {
    assert.deepEqual(sortPayments([interest], { categories: chosen, learned }), [{ categoryId: "other-income", source: "learned" }]);
  }
});

test("salary wording on a Trade Republic interest row leaves learned spending in place", () => {
  const interest = { ...payment("interest"), description: "Gehaltsabrechnung Referenz" };
  const learned = learn({}, interest, "work");
  assert.deepEqual(sortPayments([interest], { categories, learned }), [{ categoryId: "work", source: "learned" }]);
});

for (const type of ["dividend", "distribution", "dividend-equivalent"]) {
  test(`Trade Republic ${type} uses the booking type even when the security is a learned shop`, () => {
    const income = payment(type);
    const learned = learn({}, income, "clothes");
    assert.deepEqual(sortPayments([income], { categories, learned }), [{ categoryId: "interest-dividends", source: "starter" }]);
    const withoutIncome = categories.filter((c) => c.id !== "interest-dividends");
    assert.deepEqual(sortPayments([income], { categories: withoutIncome, learned }), [unsorted]);
  });
}

test("Trade Republic card MCCs fill gaps before the local list and after learned and known shops", () => {
  const card = payment("grocery");
  const expected = [
    ["grocery", "groceries"], ["electronics", "electronics"], ["computer", "electronics"],
    ["drugstore-refund", "drugstore"], ["restaurant-refund-reversal", "eating-out"], ["known-shop", "groceries"],
  ] as const;
  assert.deepEqual(sortPayments(expected.map(([id]) => payment(id)), { categories, localPlaces }),
    expected.map(([, categoryId]) => ({ categoryId, source: "starter" })));
  assert.deepEqual(sortPayments([card], { categories, localPlaces, learned: learn({}, card, "gifts") }),
    [{ categoryId: "gifts", source: "learned" }]);
  assert.deepEqual(sortPayments([card], { categories: [{ id: "eating-out" }], localPlaces }), [unsorted]);
  assert.deepEqual(sortPayments([payment("known-shop")], { categories: [{ id: "electronics" }] }), [unsorted]);
  assert.deepEqual(sortPayments([payment("ambiguous")], { categories }), [unsorted]);
});

test("specific Trade Republic merchant codes identify transport, fuel and health services", () => {
  const card = payment("grocery");
  const codes = [
    ["4112", "bus-train"], ["4121", "taxi-sharing"], ["4131", "bus-train"],
    ["5541", "car-fuel"], ["5542", "car-fuel"], ["5552", "car-fuel"],
    ["5813", "going-out"], ["8011", "health"], ["8021", "health"],
  ] as const;
  for (const [mcc_code, categoryId] of codes) {
    const raw = { ...card.raw as object, mcc_code };
    assert.deepEqual(sortPayments([{ ...card, raw }], { categories }), [{ categoryId, source: "starter" }], mcc_code);
  }
});

test("unknown Trade Republic cash types can use learned shops, known shops and the local places list", () => {
  const cash = payment("unknown-cash");
  assert.deepEqual(sortPayments([cash], { categories }), [{ categoryId: "subscriptions", source: "starter" }]);
  assert.deepEqual(sortPayments([cash], { categories, learned: learn({}, cash, "gifts") }),
    [{ categoryId: "gifts", source: "learned" }]);
  const local = { ...cash, counterparty: "Quarzfunken", description: "" };
  assert.deepEqual(sortPayments([local], { categories }), [unsorted]); // MCC is only for documented card types.
  assert.deepEqual(sortPayments([local], { categories, localPlaces }), [{ categoryId: "eating-out", source: "starter" }]);
});

test("unknown Trade Republic trades and cash securities stay unsorted even when named like a shop", () => {
  const cash = payment("unknown-cash");
  const byAssetClass = { ...cash, raw: { ...cash.raw as object, asset_class: "STOCK" } };
  const bySymbol = { ...cash, raw: { ...cash.raw as object, symbol: "XF0000000002" } };
  const learned = learn({}, cash, "gifts");
  assert.deepEqual(sortPayments([payment("unknown-trade"), byAssetClass, bySymbol], { categories, learned }),
    [unsorted, unsorted, unsorted]);
});

test("stored bank cells identify Trade Republic even when the file uses a confirmed layout", () => {
  assert.ok(file.layout);
  const confirmed = readBankFile(bytes, [{ ...file.layout, profile: undefined }]);
  assert.equal(confirmed.bank, undefined);
  const stored = JSON.parse(JSON.stringify(payments(confirmed))) as ReturnType<typeof payments>;
  const selected = stored.filter((row) => ["fictional-tr-interest", "fictional-tr-grocery"].includes(row.externalId));
  assert.deepEqual(sortPayments(selected, { categories }), [
    { categoryId: "interest-dividends", source: "starter" }, { categoryId: "groceries", source: "starter" },
  ]);
});

test("changing a required Trade Republic column name disables the bank-specific rules", () => {
  const renamed = readBankFile(Buffer.from(bytes.toString("utf8").replace('"asset_class"', '"holding_kind"')));
  const trade = payments(renamed).find((row) => row.externalId === "fictional-tr-buy-zalando")!;
  assert.deepEqual(sortPayments([trade], { categories }), [{ categoryId: "clothes", source: "starter" }]);
});

test("blank booking metadata in a Trade Republic-shaped row leaves the usual sorting available", () => {
  const shop = payment("known-shop");
  const raw = { ...shop.raw as object, category: "", type: "", mcc_code: "" };
  assert.equal(tradeRepublicRow(raw), undefined);
  assert.deepEqual(sortPayments([{ ...shop, raw }], { categories }), [{ categoryId: "groceries", source: "starter" }]);
});

test("no stored row from another bank fixture has the Trade Republic columns", async () => {
  for (const name of await bankFixtures()) {
    if (name.startsWith("trade-republic.")) continue;
    const stored = JSON.parse((await fixture(`${name}.expected.json`)).toString()) as Partial<BankFile>;
    for (const row of stored.transactions ?? []) {
      assert.equal(tradeRepublicRow(row.raw), undefined, `${name} / ${row.externalId}`);
    }
  }
});

test("words and like-named columns in another CSV cannot trigger Trade Republic rules", () => {
  const text = "Date,Amount,Description,category,type,mcc_code,asset_class,symbol\n"
    + "2026-05-01,-8,TRADING BUY,TRADING,BUY,5411,STOCK,XF0000000002\n"
    + "2026-05-02,-9,CARD_TRANSACTION,CASH,CARD_TRANSACTION,5732,,\n";
  const bytes = Buffer.from(text);
  const ordinary = readBankFile(bytes, [{
    version: 1, separator: ",", dateFormat: "YYYY-MM-DD", numberFormat: "en",
    header: ["Date", "Amount", "Description", "category", "type", "mcc_code", "asset_class", "symbol"],
    columns: { date: 0, amount: 1, text: [2] },
  }]);
  assert.equal(ordinary.transactions.length, 2);
  assert.deepEqual(sortPayments(payments(ordinary), { categories }), [unsorted, unsorted]);
  const ordinaryCard = { ...payment("grocery"), raw: { category: "CASH", type: "CARD_TRANSACTION", mcc_code: "5411" } };
  assert.deepEqual(sortPayments([ordinaryCard], { categories }), [unsorted]);
});

test("an incoming Trade Republic transfer needs only another imported account's IBAN", () => {
  const incoming = rows.get("3f2b1c4d-0000-4000-8000-000000000001")!;
  assert.ok(incoming.counterpartyIban);
  const otherAccount = {
    account: "giro", accountIban: ` ${incoming.counterpartyIban.toLowerCase().replace(/^(.{4})/, "$1 ")} `,
    date: "2026-02-01", amount: -17, counterparty: "Fiktiv Werkstatt",
  };
  assert.deepEqual(sortPayments([incoming, otherAccount], { categories })[0], { categoryId: "own-transfers", source: "structural" });
  assert.deepEqual(sortPayments([incoming, { ...otherAccount, accountIban: "DE09000000000000000001" }], { categories })[0], unsorted);
  assert.deepEqual(sortPayments([{ ...incoming, accountIban: incoming.counterpartyIban }, otherAccount], { categories })[0], unsorted);
  assert.deepEqual(sortPayments([incoming, { ...otherAccount, account: incoming.account }], { categories })[0], unsorted);
});
