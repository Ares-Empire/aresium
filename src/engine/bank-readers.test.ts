import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { zipSync } from "fflate";
import { createContext, runInContext } from "node:vm";
import { bundleEngine } from "../../scripts/build-engine.js";
import { bankFixtures, fixtureAnswer } from "../../scripts/bank-fixtures.js";
import { parseCamt } from "../import/camt.js";
import { parseVrBankCsv } from "../import/vrbank-csv.js";
import { parsePaypalCsv as serverPaypal } from "../import/paypal-csv.js";
import { detectSeparator, splitCsv } from "./readers/csv.js";
import { decodeBankFileWithEncoding } from "./readers/decode.js";
import { canonicalAmount, normalizeIban, parseAmountStrict, parseDate } from "./readers/values.js";
import * as engine from "./index.js";

const context = createContext({}); // No Node require/process/Buffer or web APIs injected.
runInContext(await bundleEngine(), context);
const bundled = context.AresiumEngine as typeof engine;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const fixture = (name: string) => readFile(new URL(`fixtures/banks/${name}`, import.meta.url));
const utf8 = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));
const ids = (file: engine.BankFile) => file.transactions.map((t) => t.externalId);

// Windows-1252 bytes for text made of its characters (the test's own encoder, checked against Node's decoder).
const HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
function windows1252(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const high = HIGH.indexOf(ch);
    if (high >= 0) bytes.push(0x80 + high);
    else if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) bytes.push(code);
    else return null;
  }
  return new Uint8Array(bytes);
}

// ── Decoding ────────────────────────────────────────────────────────────────────────────────────────────────

test("decodes UTF-8 with and without a byte order mark", () => {
  const text = "Grüße, Äpfel, Öl, Straße, 12,34 €, 🥨";
  assert.deepEqual(decodeBankFileWithEncoding(utf8(text)), { text, encoding: "utf-8" });
  assert.deepEqual(decodeBankFileWithEncoding(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(text)])), { text, encoding: "utf-8" });
  assert.equal(engine.decodeBankFile(utf8(text)), text);
});
test("decodes Windows-1252 and ISO-8859-1 umlauts when the bytes are not UTF-8", () => {
  // "Müller;Gebühr 5,00 €" in Windows-1252, and "Grüße Öl" as ISO-8859-1 writes it (the same bytes for umlauts).
  const win = new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x3b, 0x47, 0x65, 0x62, 0xfc, 0x68, 0x72, 0x20, 0x35, 0x2c, 0x30, 0x30, 0x20, 0x80]);
  assert.deepEqual(decodeBankFileWithEncoding(win), { text: "Müller;Gebühr 5,00 €", encoding: "windows-1252" });
  const latin1 = new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0xd6, 0x6c, 0x20, 0xc4, 0xe4, 0xdc]);
  assert.equal(engine.decodeBankFile(latin1), "Grüße Öl ÄäÜ");
});
test("the Windows-1252 table equals Node's decoder for every byte", () => {
  const all = new Uint8Array(256).map((_, i) => i);
  // 0xC3 0x28 etc. make this invalid UTF-8, so the Windows-1252 path is taken.
  assert.equal(engine.decodeBankFile(all), new TextDecoder("windows-1252").decode(all));
});
test("rejects broken UTF-8 (overlong, lone continuation, surrogates, cut off) in favour of Windows-1252", () => {
  for (const bytes of [[0xc0, 0x80], [0x80], [0xed, 0xa0, 0x80], [0x41, 0xe2, 0x82], [0xf5, 0x80, 0x80, 0x80]]) {
    assert.equal(decodeBankFileWithEncoding(new Uint8Array(bytes)).encoding, "windows-1252");
  }
});
test("decodes UTF-16 files with a byte order mark, and large files without running out of stack", () => {
  const text = "Datum;Betrag\n01.02.2026;-3,20 €";
  const le = [0xff, 0xfe];
  for (const ch of text) le.push(ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8);
  assert.deepEqual(decodeBankFileWithEncoding(new Uint8Array(le)), { text, encoding: "utf-16le" });
  const big = "Grüße;12,34\n".repeat(50000);
  assert.equal(engine.decodeBankFile(utf8(big)), big);
  assert.equal(engine.decodeBankFile(windows1252(big)!), big);
});

// ── CSV and cell values ─────────────────────────────────────────────────────────────────────────────────────

test("splits CSV with quotes, doubled quotes, separators and line breaks inside quotes, and stray quotes", () => {
  const text = 'a;"b;c";"say ""hi"""\r\n"multi\nline";5" screen;x\n"never closed;y';
  assert.deepEqual(splitCsv(text, ";"), [
    ["a", "b;c", 'say "hi"'], ["multi\nline", '5" screen', "x"], ["never closed;y"],
  ]);
});
test("finds the separator the table uses", () => {
  assert.equal(detectSeparator("Datum;Text;Betrag\n01.02.2026;Kaffee, Kuchen;-3,20\n02.02.2026;Brot;-2,10\n"), ";");
  assert.equal(detectSeparator('Date,Description,Amount\n2026-02-01,"Coffee; cake",-3.20\n2026-02-02,Bread,-2.10\n'), ",");
  assert.equal(detectSeparator("Date\tText\tAmount\n2026-02-01\tCoffee, cake\t-3.20\n"), "\t");
});
test("reads amounts strictly in the stated number format", () => {
  const de: [string, string | null][] = [["-1.234,56", "-1234.56"], ["12,3", "12.30"], ["12,34-", "-12.34"], ["+5", "5.00"],
    ["1.234,56 €", "1234.56"], ["EUR -0,99", "-0.99"], ["−7,00", "-7.00"], ["-0,00", "0.00"], ["0,1234", "0.1234"],
    ["12.34", null], ["01.02.2026", null], ["abc", null], ["", null]];
  for (const [input, want] of de) assert.equal(parseAmountStrict(input, "de"), want, input);
  const en: [string, string | null][] = [["-1,234.56", "-1234.56"], ["(12.50)", "-12.50"], ["$3.2", "3.20"], ["12,34", null]];
  for (const [input, want] of en) assert.equal(parseAmountStrict(input, "en"), want, input);
  assert.equal(canonicalAmount(false, "007", "5000"), "7.50");
});
test("reads dates strictly, with the time ignored and impossible dates refused", () => {
  assert.equal(parseDate("05.02.2026", "DD.MM.YYYY"), "2026-02-05");
  assert.equal(parseDate("5.2.26", "DD.MM.YY"), "2026-02-05");
  assert.equal(parseDate("2026-02-05 10:22:33", "YYYY-MM-DD"), "2026-02-05");
  assert.equal(parseDate("02/05/2026", "MM/DD/YYYY"), "2026-02-05");
  assert.equal(parseDate("20260205", "YYYYMMDD"), "2026-02-05");
  for (const [v, f] of [["30.02.2026", "DD.MM.YYYY"], ["13/13/2026", "DD/MM/YYYY"], ["37040044", "YYYYMMDD"], ["offen", "DD.MM.YYYY"]] as const) {
    assert.equal(parseDate(v, f), null, v);
  }
});
test("checks IBANs by their check digits", () => {
  assert.equal(normalizeIban("DE89 3704 0044 0532 0130 00"), "DE89370400440532013000");
  assert.equal(normalizeIban("DE88370400440532013000"), null);
  assert.equal(normalizeIban("0532013000"), null);
});

// ── Ids ────────────────────────────────────────────────────────────────────────────────────────────────────

const unknownCsv = (rows: string[]) =>
  ["Fiktivbank Kontoauszug", "", "Datum;Empfänger;Zweck;Betrag;Saldo", ...rows].join("\n") + "\n";
const ROWS = [
  "01.02.2026;Märchenbäckerei;Brötchen;-3,20;996,80",
  "01.02.2026;Märchenbäckerei;Brötchen;-3,20;993,60",
  "03.02.2026;Fiktivbüro;Erstattung;23,45;1.017,05",
  "04.02.2026;Fiktiv Markt;Einkauf;-12,00;1.005,05",
];

test("two identical payments on one day stay two, with ids stable across overlapping imports", () => {
  const guess = engine.guessCsvLayout(unknownCsv(ROWS));
  assert.ok(guess.layout);
  const all = engine.readCsv(unknownCsv(ROWS), guess.layout);
  assert.equal(new Set(ids(all)).size, 4);
  const early = engine.readCsv(unknownCsv(ROWS.slice(0, 3)), guess.layout);
  const late = engine.readCsv(unknownCsv(ROWS.slice(2)), guess.layout);
  assert.deepEqual(ids(early), ids(all).slice(0, 3));
  assert.deepEqual(ids(late), ids(all).slice(2));
});

test("ids ignore columns the person edits in online banking (category, note)", async () => {
  const text = (await fixture("commerzbank.csv")).toString("utf8");
  const edited = text.replace(";Wohnen\n", ";Haushalt\n").replace(";Einkommen\n", ";\n");
  assert.notEqual(edited, text);
  assert.deepEqual(ids(engine.readBankText(edited)), ids(engine.readBankText(text)));
});

// ── The server's readers keep their ids ───────────────────────────────────────────────────────────────────

test("VR Bank CSV keeps the server reader's ids; a repeated booking gets its own; a row without a date is skipped", async () => {
  const text = (await fixture("../vrbank.csv")).toString("utf8");
  const file = engine.readBankFile(utf8(text));
  assert.equal(file.bank?.id, "volksbank");
  assert.deepEqual(ids(file), parseVrBankCsv(text).transactions.map((t) => t.externalId));
  const lines = text.trimEnd().split("\n");
  const doubled = [...lines, lines[1], ";;;;Summe;;0,00;EUR;;"].join("\n");
  const again = engine.readBankFile(utf8(doubled));
  const old = parseVrBankCsv(doubled).transactions.map((t) => t.externalId);
  assert.deepEqual(ids(again).slice(0, 2), old.slice(0, 2));
  assert.equal(old[2], old[0]); // the server's reader gave the repeat the same id
  assert.notEqual(ids(again)[2], ids(again)[0]);
  assert.equal(again.transactions.length, 3);
  assert.equal(again.skipped, 1);
});
test("VR CAMT keeps the server reader's ids; a repeat gets its own; pending entries are skipped", async () => {
  const text = (await fixture("camt052-vr.xml")).toString("utf8");
  const old = parseCamt(text).transactions.map((t) => t.externalId);
  const file = engine.readBankFile(utf8(text));
  assert.deepEqual(ids(file).slice(0, 2), old.slice(0, 2));
  assert.equal(old[2], old[1]);
  assert.notEqual(ids(file)[2], ids(file)[1]);
  assert.equal(file.transactions.length, 3);
  assert.equal(file.skipped, 1);
  const original = (await fixture("../camt.xml")).toString("utf8");
  assert.deepEqual(ids(engine.readBankFile(utf8(original))), parseCamt(original).transactions.map((t) => t.externalId));
});
test("PayPal keeps its transaction codes as ids", async () => {
  const file = engine.readBankFile(await fixture("../paypal.csv"));
  assert.equal(file.format, "paypal");
  assert.deepEqual(ids(file), ["FICTIONAL-PAY-1", "FICTIONAL-FUND", "FICTIONAL-REFUND"]);
});

test("phone PayPal readers leave unnamed entries without a counterparty and preserve their type and ids", () => {
  const types = ["Allgemeine Gebühr (unabhängig von Zahlung)", "Allgemeiner Bonus", "PayPal-Käuferschutzbonus, Beispiel",
    "Rückbuchung von ACH-Gutschrift", "Von Nutzer eingeleitete Abbuchung", "Allgemeine Währungsumrechnung"];
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  for (const [dateColumn, typeColumn, amountColumn, idColumn, emailColumn, currencyColumn] of [
    ["Datum", "Typ", "Netto", "Transaktionscode", "Absender E-Mail-Adresse", "Währung"],
    ["Date", "Type", "Net", "Transaction ID", "From Email Address", "Currency"],
    ["Datum", "Beschreibung", "Netto", "Transaktionscode", "Absender E-Mail-Adresse", "Währung"],
  ]) {
    const rows = types.map((type, i) => ["2026-10-08", i === 1 ? " " : "", type, "-3.50", `OWN-${i}`, "owner@example.invalid", "EUR"]);
    rows.push(["2026-10-08", "Beispielshop", "Allgemeine Zahlung", "-4.50", "SHOP", "shop@example.invalid", "EUR"]);
    const text = [[dateColumn, "Name", typeColumn, amountColumn, idColumn, emailColumn, currencyColumn], ...rows]
      .map((row) => row.map(quote).join(",")).join("\n");
    const serverRows = serverPaypal(text).transactions;
    for (const file of [engine.readBankText(text), bundled.readBankText(text), engine.parsePaypalCsv(text), bundled.parsePaypalCsv(text)]) {
      assert.deepEqual(json(file.transactions.map((p) => p.externalId)), serverRows.map((p) => p.externalId));
      assert.deepEqual(json(file.transactions.at(-1)), json(serverRows.at(-1)));
      file.transactions.slice(0, types.length).forEach((payment, i) => {
        assert.equal(payment.counterparty, null);
        assert.equal(payment.description, types[i]);
        assert.equal(payment.amount, serverRows[i].amount);
        assert.deepEqual(json(payment.raw), json(serverRows[i].raw));
        assert.equal(engine.merchantKey({ ...payment, amount: Number(payment.amount) }), engine.merchantKey({ description: types[i] }));
        assert.equal(serverRows[i].counterparty, "owner@example.invalid"); // server import path stays unchanged
      });
      assert.equal(file.transactions.at(-1)?.counterparty, "Beispielshop");
    }
    const payments = engine.readBankText(text).transactions.map((p) => ({ ...p, amount: Number(p.amount) }));
    assert.equal(new Set(payments.slice(0, types.length).map(engine.merchantKey)).size, types.length);
    const learned = engine.learn({}, payments[0], "fees");
    assert.deepEqual(engine.sortPayments(payments.slice(0, 4), { categories: engine.DEFAULT_CATEGORIES, learned }).map((p) => p.source),
      ["learned", null, null, null]);
  }
});

// ── CAMT and MT940 ─────────────────────────────────────────────────────────────────────────────────────────

test("CAMT from other banks: the bank reference or a hash, never the payer's EndToEndId", async () => {
  const camt054 = engine.readBankFile(await fixture("camt054.xml"));
  assert.equal(camt054.transactions[0].externalId, "FICT-DKB-9001");
  assert.notEqual(camt054.transactions[1].externalId, "REUSED-EVERY-MONTH");
  assert.equal(camt054.transactions[0].bookingDate, "2026-02-06T00:00:00.000Z"); // the date as written, not UTC
  const camt053 = engine.readBankFile(await fixture("camt053-v08.xml"));
  assert.deepEqual(camt053.transactions.map((t) => t.counterparty), ["Fiktiv Werke GmbH", "Café Märchen", "Café Märchen", "Fiktiv Stadtwerke"]);
  assert.deepEqual(camt053.transactions.map((t) => t.balance), ["2300.00", "2296.80", "2293.60", "2257.20"]);
  assert.ok(camt053.transactions.every((t) => t.balanceChecked === true));
  assert.equal(new Set(ids(camt053)).size, 4);
});
test("CAMT gives no balances with a missing or mismatched closing", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8");
  const closing = /<Bal><Tp><CdOrPrtry><Cd>CLBD<\/Cd>[\s\S]*?<\/Bal>/;
  for (const [variant, problems] of [
    [text.replace(closing, ""), undefined],
    [text.replace("2257.20", "2257.21"), [{ reason: "mismatch", firstDay: "2026-02-02", lastDay: "2026-02-06" }]],
    [text.replace("2257.20", "2257.21").replace("<Dt><Dt>2026-02-02</Dt></Dt>", ""),
      [{ reason: "mismatch", lastDay: "2026-02-06" }]],
    [text.replace("500.00", "unreadable"), [{ reason: "mismatch", firstDay: "2026-02-02", lastDay: "2026-02-06" }]],
    [text.replace("2257.20", "unreadable"), [{ reason: "mismatch", firstDay: "2026-02-02", lastDay: "2026-02-06" }]],
    [text.replace("<CdtDbtInd>CRDT</CdtDbtInd>", ""), [{ reason: "mismatch", firstDay: "2026-02-02", lastDay: "2026-02-06" }]],
  ] as const) {
    const { transactions, statementProblems } = engine.readBankText(variant);
    assert.deepEqual(statementProblems, problems);
    assert.equal(transactions.length, 4);
    assert.ok(transactions.every((t) => t.balance === undefined && t.balanceChecked === undefined));
  }
});
test("CAMT needs a declared period to bound an undated skipped booking", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8").replace(/<Bal>.*?<\/Bal>/g, "");
  const readable = text.replace(/<Ntry>[\s\S]*?<\/Ntry>/g, (entry, offset: number) =>
    offset === text.indexOf("<Ntry>") ? entry : "");
  for (const [date, problems] of [
    ["", [{ reason: "skippedBooked" }]],
    ["<BookgDt><Dt>2026-02-08</Dt></BookgDt>", [
      { reason: "skippedBooked", firstDay: "2026-02-03", lastDay: "2026-02-08" },
    ]],
  ] as const) {
    const file = engine.readBankText(readable.replace("</Stmt>", `<Ntry>${date}</Ntry></Stmt>`));
    assert.equal(file.transactions.length, 1);
    assert.equal(file.skippedBookedCount, 1);
    assert.deepEqual(file.statementProblems, problems);
  }
});
test("CAMT certifies a complete booked statement even when it skips a pending entry", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8");
  const inject = (entry: string) => engine.readBankText(text.replace("</Stmt>", `${entry}</Stmt>`));
  const unreadable = inject("<Ntry><BookgDt><Dt>2026-02-06</Dt></BookgDt></Ntry>");
  const pending = inject("<Ntry><Sts><Cd>PDNG</Cd></Sts><Amt Ccy=\"EUR\">9.00</Amt></Ntry>");
  for (const file of [unreadable, pending]) {
    assert.equal(file.skipped, 1);
    assert.equal(file.transactions.length, 4);
  }
  assert.deepEqual(unreadable.statementProblems, [
    { reason: "skippedBooked", firstDay: "2026-02-02", lastDay: "2026-02-06" },
  ]);
  assert.equal(unreadable.skippedBookedCount, 1);
  assert.equal(pending.statementProblems, undefined);
  assert.equal(pending.skippedBookedCount, undefined);
  assert.ok(unreadable.transactions.every(t => t.balance === undefined && t.balanceChecked === undefined));
  assert.ok(pending.transactions.every(t => t.balanceChecked === true));
});
test("CAMT combines final balance dates and FrToDt and widens to every readable booking day", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8");
  const period = "<FrToDt><FrDtTm>2026-02-01T22:00:00-03:00</FrDtTm><ToDtTm>2026-02-05T23:59:59</ToDtTm></FrToDt>";
  const unreadable = "<Ntry><BookgDt><Dt>2026-02-08</Dt></BookgDt></Ntry>";
  const file = engine.readBankText(text.replace("</Stmt>", `${period}${unreadable}</Stmt>`));
  assert.deepEqual(file.statementProblems, [
    { reason: "skippedBooked", firstDay: "2026-02-01", lastDay: "2026-02-08" },
  ]);
  const inside = period.replace("2026-02-01", "2026-02-03");
  assert.deepEqual(engine.readBankText(text.replace("</Stmt>", `${inside}<Ntry/></Stmt>`)).statementProblems, [
    { reason: "skippedBooked", firstDay: "2026-02-02", lastDay: "2026-02-06" },
  ]);
});
test("CAMT reports currency omissions without changing readable bookings or the skip count", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8");
  const file = engine.readBankText(text.replace(/(<Ntry>[\s\S]*?<Amt Ccy=")EUR/, "$1USD"));
  assert.equal(file.transactions[0].currency, "USD");
  assert.equal(file.skipped, 0);
  assert.equal(file.skippedBookedCount, undefined);
  assert.deepEqual(file.statementProblems, [
    { reason: "skippedBooked", firstDay: "2026-02-02", lastDay: "2026-02-06" },
  ]);
});
test("CAMT refuses anchors for an intermediate closing, mixed currencies or multiple accounts", async () => {
  const text = (await fixture("camt053-v08.xml")).toString("utf8");
  const otherAccount = text.match(/<Stmt>[\s\S]*?<\/Stmt>/)![0].replace("DE45760501010000987654", "DE55120300000000556699");
  const multi = text.replace("</BkToCstmrStmt>", `${otherAccount}</BkToCstmrStmt>`);
  const variants = [
    text.replace("<Cd>CLBD</Cd>", "<Cd>ITBD</Cd>"),
    text.replace('<Amt Ccy="EUR">500.00</Amt>', '<Amt Ccy="USD">500.00</Amt>'),
    text.replace('<Amt Ccy="EUR">2257.20</Amt>', '<Amt Ccy="USD">2257.20</Amt>'),
    text.replace(/(<Ntry>[\s\S]*?<Amt Ccy=")EUR/, "$1USD"),
    text.replace("<Ccy>EUR</Ccy>", "<Ccy>USD</Ccy>"),
  ];
  for (const variant of variants) {
    const file = engine.readBankText(variant);
    assert.equal(file.transactions.length, 4);
    assert.ok(file.transactions.every(t => t.balance === undefined && t.balanceChecked === undefined));
  }
  const file = engine.readBankText(multi);
  assert.equal(file.account?.iban, "DE45760501010000987654");
  assert.equal(file.transactions.length, 8);
  assert.ok(file.transactions.every(t => t.balance === undefined && t.balanceChecked === undefined));
});
test("MT940: German :86: subfields, reversals, the year boundary, balances, repeats", async () => {
  const file = engine.readBankFile(await fixture("mt940.sta"));
  const [first, , coffee1, coffee2, reversal] = file.transactions;
  assert.equal(first.bookingDate, "2026-01-02T00:00:00.000Z");
  assert.equal(first.valueDate, "2025-12-31T00:00:00.000Z");
  assert.equal(first.counterparty, "Fiktiv Streaming Deutschland GmbH");
  assert.equal(first.description, "Fiktiv Streaming Monatsabo Januar");
  assert.equal(reversal.amount, "19.99");
  assert.notEqual(coffee1.externalId, coffee2.externalId);
  assert.equal(file.transactions.at(-1)!.balance, "1398.60");
  assert.ok(file.transactions.every((t) => t.balanceChecked === true));
});
test("MT940 gives no balances with a missing or mismatched closing", async () => {
  const text = (await fixture("mt940.sta")).toString("utf8");
  const missing = engine.readBankText(text.replace(/^:62F:.*$/gm, ""));
  assert.equal(missing.transactions.length, 6);
  assert.ok(missing.transactions.every((t) => t.balance === undefined && t.balanceChecked === undefined));
  assert.equal(missing.statementProblems, undefined);
  const mismatch = engine.readBankText(text.replace("1398,60", "1398,61"));
  assert.equal(mismatch.transactions.length, 6);
  assert.ok(mismatch.transactions.slice(2).every((t) => t.balance === undefined && t.balanceChecked === undefined));
  assert.deepEqual(mismatch.statementProblems, [
    { reason: "mismatch", firstDay: "2026-01-02", lastDay: "2026-01-07" },
  ]);
});
test("MT940 checks each page and uses only the final boundaries of its chain", async () => {
  const text = (await fixture("mt940.sta")).toString("utf8");
  const pages = text.replace(":62F:C260102", ":62M:C260102")
    .replace(":28C:00002/001", ":28C:00001/002").replace(":60F:C260102", ":60M:C260102");
  const clean = engine.readBankText(pages);
  assert.equal(clean.statementProblems, undefined);
  assert.ok(clean.transactions.slice(0, 2).every(t => t.balanceChecked === undefined));
  assert.ok(clean.transactions.slice(2).every(t => t.balanceChecked === true));
  const interim = pages.replace(":60F:C251230", ":60M:C251230");
  const unreadable = engine.readBankText(interim.replace(":62M:", ":61:FICTIONAL-UNREADABLE\n:62M:"));
  assert.equal(unreadable.skippedBookedCount, 1);
  assert.deepEqual(unreadable.statementProblems, [
    { reason: "skippedBooked", lastDay: "2026-01-07" },
  ]);
  const mismatch = engine.readBankText(pages.replace(":62M:C260102EUR1430,01", ":62M:C260102EUR1430,02"));
  assert.deepEqual(mismatch.statementProblems, [
    { reason: "mismatch", firstDay: "2025-12-30", lastDay: "2026-01-07" },
    { reason: "mismatch", firstDay: "2025-12-30", lastDay: "2026-01-07" },
  ]);
  assert.ok(mismatch.transactions.every(t => t.balanceChecked === undefined));

  for (const amount of ["250,00", "1430,01"]) {
    const broken = engine.readBankText(interim.replace(amount, "unreadable"));
    assert.deepEqual(broken.statementProblems, [
      amount === "250,00" ? { reason: "mismatch", lastDay: "2026-01-07" } : { reason: "mismatch" },
    ]);
    assert.ok(broken.transactions.slice(0, 2).every(t => t.balanceChecked === undefined));
  }
  const withoutPeriod = engine.readBankText(pages.replace(/^:60F:.*$/m, "").replace(":62M:",
    ":61:2512319999DR1,00NDDTNONREF\n:62M:"));
  assert.deepEqual(withoutPeriod.statementProblems, [{ reason: "skippedBooked", lastDay: "2026-01-07" }]);
  const undatedInterim = engine.readBankText(pages.replace(":62M:C260102EUR1430,01", ":62M:C260230EUR1430,02"));
  assert.deepEqual(undatedInterim.statementProblems, mismatch.statementProblems);
});
test("MT940 requires every booked entry and a final closing in the statement currency", async () => {
  const text = (await fixture("mt940.sta")).toString("utf8");
  const cases = [
    { text: text.replace(":62F:C260102", ":61:FICTIONAL-UNREADABLE\n:62F:C260102"), skipped: 1, problem: true },
    { text: text.replace(":62F:C260102", ":62M:C260102"), skipped: 0, problem: false },
    { text: text.replace(":62F:C260102EUR", ":62F:C260102USD"), skipped: 0, problem: false },
    { text: text.replace(":60F:C251230EUR", ":60F:C251230USD"), skipped: 0, problem: true },
    { text: text.replace("0102DR19,99", "0102DD19,99"), skipped: 0, problem: true },
  ];
  for (const { text: variant, skipped, problem } of cases) {
    const file = engine.readBankText(variant);
    assert.equal(file.transactions.length, 6);
    assert.equal(file.skipped, skipped);
    assert.equal(file.skippedBookedCount, skipped || undefined);
    assert.deepEqual(file.statementProblems, problem ? [
      { reason: "skippedBooked", firstDay: "2025-12-30", lastDay: "2026-01-02" },
    ] : undefined);
    assert.ok(file.transactions.slice(0, 2).every(t => t.balance === undefined && t.balanceChecked === undefined));
    assert.ok(file.transactions.slice(2).every(t => t.balanceChecked === true));
  }
});
test("MT940 certifies neither account in a multi-account file", async () => {
  const text = (await fixture("mt940.sta")).toString("utf8");
  const account = ":25:76050101/0000987654";
  const second = text.lastIndexOf(account);
  const file = engine.readBankText(text.slice(0, second) + text.slice(second).replace(account, ":25:76050101/1234567890"));
  assert.equal(file.transactions.length, 6);
  assert.ok(file.transactions.every(t => t.balance === undefined && t.balanceChecked === undefined));
});
test("MT942 (intraday, not booked yet) statements are skipped", () => {
  const text = [":20:FICT", ":25:76050101/0000987654", ":28C:1", ":34F:EUR0,", ":13D:2602051200+0100",
    ":61:2602050205DR9,99NMSCNONREF", ":86:005?00KARTENZAHLUNG?20Vorgemerkt", "-"].join("\r\n");
  const file = engine.readBankText(text);
  assert.equal(file.transactions.length, 0);
  assert.equal(file.skipped, 1);
  assert.equal(file.statementProblems, undefined);
  assert.equal(file.skippedBookedCount, undefined);
});

test("a ZIP concatenates the problems from both member statements", async () => {
  const text = (await fixture("mt940.sta")).toString("utf8");
  const members = text.split(/(?=^:20:)/m);
  assert.equal(members.length, 2);
  const bytes = zipSync({
    "first.sta": utf8(members[0].replace(":62F:", ":61:FICTIONAL-UNREADABLE\r\n:62F:")),
    "second.sta": utf8(members[1].replace("1398,60", "1398,61")),
  });
  assert.deepEqual(engine.readBankFile(bytes).statementProblems, [
    { reason: "skippedBooked", firstDay: "2025-12-30", lastDay: "2026-01-02" },
    { reason: "mismatch", firstDay: "2026-01-02", lastDay: "2026-01-07" },
  ]);
  assert.deepEqual(json(bundled.readBankFile(bytes)), json(engine.readBankFile(bytes)));
  assert.equal(engine.readBankFile(bytes).skippedBookedCount, 1);
});

const mtAccount = "DE55120300000000556699";
const mtPage = (opening: string, closing: string, ...entries: string[]) =>
  [":20:FICT", `:25:${mtAccount}`, opening, ...entries, closing, "-\n"].join("\n");
const emptyFirstPage = mtPage(":60F:C260901EUR100,00", ":62M:C260930EUR100,00");
const sep20Debit = ":61:260920D10,00NMSCNONREF";
const undatedDebit = ":61:260999D5,00NMSCNONREF";
const problemLastPage = mtPage(":60M:C260930EUR100,00", ":62F:C260930EUR90,00", undatedDebit, sep20Debit);
const fullSeptember = { reason: "skippedBooked", firstDay: "2026-09-01", lastDay: "2026-09-30" };
const openSeptemberStart = { reason: "skippedBooked", lastDay: "2026-09-30" };

// design row 1
test("MT940 keeps the final start from an empty first page", () => {
  const file = engine.readBankText(emptyFirstPage + problemLastPage);
  assert.deepEqual(file.statementProblems, [fullSeptember]);
  assert.equal(file.skippedBookedCount, 1);
  assert.equal(file.transactions.length, 1);
});

// design row 2
test("MT940 leaves the start open for a final page on its own", () => {
  assert.deepEqual(engine.readBankText(problemLastPage).statementProblems, [openSeptemberStart]);
});

// design row 3
test("MT940 leaves the end open for a first page on its own", () => {
  const file = engine.readBankText(mtPage(":60F:C260901EUR100,00", ":62M:C260930EUR100,00", undatedDebit));
  assert.deepEqual(file.statementProblems, [{ reason: "skippedBooked", firstDay: "2026-09-01" }]);
});

// design row 4
test("MT940 leaves both ends open for a mismatching middle page on its own", () => {
  const file = engine.readBankText(mtPage(":60M:C260915EUR100,00", ":62M:C260930EUR89,00", sep20Debit));
  assert.deepEqual(file.statementProblems, [{ reason: "mismatch" }]);
});

// design row 5
test("MT940 bounds a problem on the middle page using the whole chain", () => {
  const middle = mtPage(":60M:C260915EUR100,00", ":62M:C260925EUR100,00", undatedDebit);
  const last = mtPage(":60M:C260925EUR100,00", ":62F:C260930EUR90,00", sep20Debit);
  const file = engine.readBankText(emptyFirstPage + middle + last);
  assert.deepEqual(file.statementProblems, [fullSeptember]);
  assert.equal(file.transactions[0].balanceChecked, true);
  const earlierBooking = last.replace(sep20Debit, ":61:260831D10,00NMSCNONREF");
  assert.deepEqual(engine.readBankText(emptyFirstPage + middle + earlierBooking).statementProblems, [
    { ...fullSeptember, firstDay: "2026-08-31" },
  ]);
});

// design row 6
test("MT940 reports a mismatch over the same chain when interim balances differ", () => {
  const otherAmount = problemLastPage.replace(":60M:C260930EUR100,00", ":60M:C260930EUR105,00");
  const otherCurrency = problemLastPage.replace(":60M:C260930EUR", ":60M:C260930USD");
  for (const finalPage of [otherAmount, otherCurrency]) {
    const file = engine.readBankText(emptyFirstPage + finalPage);
    assert.deepEqual(file.statementProblems, [{ ...fullSeptember, reason: "mismatch" }]);
    assert.equal(file.skippedBookedCount, 1);
    assert.equal(file.transactions[0].balanceChecked, undefined);
  }
});

// design row 7
test("MT940 starts a new chain when page accounts differ", () => {
  const otherAccount = problemLastPage.replace(mtAccount, "76050101/1234567890");
  assert.deepEqual(engine.readBankText(emptyFirstPage + otherAccount).statementProblems, [openSeptemberStart]);
});

// design row 8
test("MT940 links pages across an MT942 block", () => {
  const intraday = [":20:FICT", `:25:${mtAccount}`, ":34F:EUR0,", undatedDebit, "-\n"].join("\n");
  const file = engine.readBankText(emptyFirstPage + intraday + problemLastPage);
  assert.deepEqual(file.statementProblems, [fullSeptember]);
  assert.equal(file.skipped, 2);
  assert.equal(file.skippedBookedCount, 1);
});

// design row 9
test("MT940 widens a closed start to an earlier booking value day", () => {
  const file = engine.readBankText(mtPage(":60F:C260901EUR100,00", ":62F:C260930EUR90,00",
    undatedDebit, ":61:260831D10,00NMSCNONREF"));
  assert.deepEqual(file.statementProblems, [{ ...fullSeptember, firstDay: "2026-08-31" }]);
});

// design row 10
test("MT940 leaves the start open when the final opening date is unreadable", () => {
  const file = engine.readBankText(mtPage(":60F:C260230EUR100,00", ":62F:C260930EUR89,00", sep20Debit));
  assert.deepEqual(file.statementProblems, [{ reason: "mismatch", lastDay: "2026-09-30" }]);
});

test("MT940 leaves both ends open when the final dates are reversed", () => {
  const file = engine.readBankText(mtPage(":60F:C261001EUR100,00", ":62F:C260930EUR100,00", undatedDebit));
  assert.deepEqual(file.statementProblems, [{ reason: "skippedBooked" }]);
  assert.equal(file.transactions.length, 0);
});

test("MT940 reports a missing middle page and withholds certification after the gap", () => {
  const first = mtPage(":60F:C260901EUR100,00", ":62M:C260929EUR90,00", ":61:260929D10,00NMSCNONREF");
  const middle = mtPage(":60M:C260929EUR90,00", ":62M:C260930EUR70,00", ":61:260930D20,00NMSCNONREF");
  const last = mtPage(":60M:C260930EUR70,00", ":62F:C261002EUR65,00", ":61:261002D5,00NMSCNONREF");
  const complete = engine.readBankText(first + middle + last);
  assert.equal(complete.statementProblems, undefined);
  assert.equal(complete.transactions.at(-1)?.balanceChecked, true);
  assert.equal(complete.transactions.at(-1)?.balance, "65.00");

  const incomplete = engine.readBankText(first + last);
  assert.deepEqual(incomplete.statementProblems, [
    { reason: "mismatch", firstDay: "2026-09-01", lastDay: "2026-10-02" },
  ]);
  assert.equal(incomplete.transactions.length, 2);
  assert.equal(incomplete.transactions[1].balanceChecked, undefined);
  assert.equal(incomplete.transactions[1].balance, undefined);
});

const camtStatement = (kind: "052" | "053" | "054", body: string) => {
  const [book, statement] = {
    "052": ["BkToCstmrAcctRpt", "Rpt"], "053": ["BkToCstmrStmt", "Stmt"], "054": ["BkToCstmrDbtCdtNtfctn", "Ntfctn"],
  }[kind];
  return `<Document><${book}><${statement}><Acct><Id><IBAN>${mtAccount}</IBAN></Id><Ccy>EUR</Ccy></Acct>
    ${body}</${statement}></${book}></Document>`;
};
const camtBalance = (code: string, day: string, amount: string, subtype = "") =>
  `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry>${subtype}</Tp><Amt Ccy="EUR">${amount}</Amt>
    <CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal>`;
const camtDebit = (day: string, amount: string) =>
  `<Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>${day}</Dt></BookgDt></Ntry>`;
const septemberCamtPeriod = "<FrToDt><FrDt>2026-09-01</FrDt><ToDt>2026-09-30</ToDt></FrToDt>";

test("CAMT leaves both ends open when the final dates are reversed", () => {
  const reversedPeriod = "<FrToDt><FrDt>2026-09-30</FrDt><ToDt>2026-09-01</ToDt></FrToDt>";
  const reversedBalances = camtBalance("OPBD", "2026-09-30", "100.00") + camtBalance("CLBD", "2026-09-01", "100.00");
  for (const boundaries of [reversedPeriod, reversedBalances]) {
    for (const entry of ["<Ntry/>", camtDebit("2026-09-20", "unreadable")]) {
      const file = engine.readBankText(camtStatement("053", boundaries + entry));
      assert.deepEqual(file.statementProblems, [{ reason: "skippedBooked" }]);
      assert.equal(file.transactions.length, 0);
    }
  }
});

test("CAMT uses the earliest final opening and the latest final closing for its range", () => {
  const balances = camtBalance("OPBD", "2026-10-10", "100.00") + camtBalance("PRCD", "2026-10-01", "110.00")
    + camtBalance("CLBD", "2026-10-31", "80.00") + camtBalance("CLBD", "2026-10-28", "90.00");
  const file = engine.readBankText(camtStatement("053", balances + "<Ntry/>"));
  assert.deepEqual(file.statementProblems, [
    { reason: "skippedBooked", firstDay: "2026-10-01", lastDay: "2026-10-31" },
  ]);
  const clean = engine.readBankText(camtStatement("053", balances + camtDebit("2026-10-20", "10.00")));
  assert.equal(clean.statementProblems, undefined);
  assert.equal(clean.transactions[0].balanceChecked, true);
  assert.equal(clean.transactions[0].balance, "90.00");
});

// design row 11
test("CAMT.053 bounds an undated entry with FrToDt", () => {
  const file = engine.readBankText(camtStatement("053", septemberCamtPeriod + "<Ntry/>"));
  assert.deepEqual(file.statementProblems, [fullSeptember]);
});

// design row 12
test("CAMT.053 bounds an undated entry with final balance dates", () => {
  const file = engine.readBankText(camtStatement("053",
    camtBalance("OPBD", "2026-08-31", "100.00") + camtBalance("CLBD", "2026-09-30", "90.00") + "<Ntry/>"));
  assert.deepEqual(file.statementProblems, [{ ...fullSeptember, firstDay: "2026-08-31" }]);
});

// design row 13
test("CAMT leaves the start open with only an INTM opening balance", () => {
  const subtype = "<SubTp><Cd>INTM</Cd></SubTp>";
  const start = camtBalance("OPBD", "2026-09-30", "100.00", subtype);
  const end = camtBalance("CLBD", "2026-09-30", "90.00");
  const entries = "<Ntry/>" + camtDebit("2026-09-20", "10.00");
  assert.deepEqual(engine.readBankText(camtStatement("053", start + end + entries)).statementProblems, [openSeptemberStart]);
  const interimEnd = camtBalance("CLBD", "2026-09-30", "90.00", subtype);
  assert.deepEqual(engine.readBankText(camtStatement("053", start + interimEnd + entries)).statementProblems, [
    { reason: "skippedBooked" },
  ]);
});

// design row 14
test("CAMT uses a From date on its own", () => {
  const file = engine.readBankText(camtStatement("053", "<FrToDt><FrDt>2026-09-01</FrDt></FrToDt><Ntry/>"));
  assert.deepEqual(file.statementProblems, [{ reason: "skippedBooked", firstDay: "2026-09-01" }]);
});

// design row 15
test("CAMT.054 without boundaries distinguishes undated, dated skipped, and clean entries", () => {
  const read = (entries: string) => engine.readBankText(camtStatement("054", entries)).statementProblems;
  const booking = camtDebit("2026-09-20", "10.00");
  assert.deepEqual(read(booking + "<Ntry/>"), [{ reason: "skippedBooked" }]);
  assert.deepEqual(read(booking + camtDebit("2026-09-25", "unreadable")), [
    { reason: "skippedBooked", firstDay: "2026-09-20", lastDay: "2026-09-25" },
  ]);
  assert.equal(read(booking), undefined);
});

// design row 16
test("CAMT.052 keeps a one-day period for a skipped entry", () => {
  const period = "<FrToDt><FrDt>2026-09-20</FrDt><ToDt>2026-09-20</ToDt></FrToDt>";
  const file = engine.readBankText(camtStatement("052", period + camtDebit("2026-09-20", "unreadable")));
  assert.deepEqual(file.statementProblems, [{ reason: "skippedBooked", firstDay: "2026-09-20", lastDay: "2026-09-20" }]);
});

// design row 17
test("MT940 pages in separate ZIP members have separate chains", () => {
  const zip = zipSync({ "first.sta": utf8(emptyFirstPage), "last.sta": utf8(problemLastPage) });
  assert.deepEqual(engine.readBankFile(zip).statementProblems, [openSeptemberStart]);
});

// design row 24
test("clean CAMT and chained MT940 report no statement problems", () => {
  const camt = camtStatement("053", septemberCamtPeriod + camtBalance("OPBD", "2026-09-01", "100.00")
    + camtBalance("CLBD", "2026-09-30", "90.00") + camtDebit("2026-09-20", "10.00"));
  const mt940 = emptyFirstPage + problemLastPage.replace(undatedDebit + "\n", "");
  for (const text of [camt, mt940]) {
    const file = engine.readBankText(text);
    assert.equal(file.statementProblems, undefined);
    assert.equal(file.transactions.length, 1);
    assert.equal(file.transactions[0].balanceChecked, true);
  }
});

// ── The other party's IBAN ─────────────────────────────────────────────────────────────────────────────────

const others = (file: engine.BankFile) => file.transactions.map((t) => t.counterpartyIban ?? null);
test("readers give the other party's IBAN: CAMT's creditor or debtor account, MT940's ?31, a CSV's IBAN column", async () => {
  const stadtwerke = "DE34701500000000246810", werke = "DE96100500000000123456";
  // CAMT: the debtor's account on money in, the creditor's on money out; none for card payments.
  assert.deepEqual(others(engine.readBankFile(await fixture("camt053-v08.xml"))), [werke, null, null, stadtwerke]);
  const mt940 = (await fixture("mt940.sta")).toString("utf8");
  assert.deepEqual(others(engine.readBankText(mt940)), [stadtwerke, null, null, null, null, null]);
  assert.deepEqual(others(engine.readBankFile(await fixture("sparkasse-camt.csv"))), [stadtwerke, null, null, werke]);
  // The cell as a person or bank may write it: spaces, lower case. An old account number is not an IBAN.
  const spaced = (await fixture("sparkasse-camt.csv")).toString("utf8").replace(`"${stadtwerke}"`, '"de34 7015 0000 0000 2468 10"');
  assert.equal(engine.readBankText(spaced).transactions[0].counterpartyIban, stadtwerke);
  assert.equal(engine.readBankText(mt940.replace(`?31${stadtwerke}`, "?310000246810")).transactions[0].counterpartyIban, undefined);
  // PayPal's export has none.
  assert.deepEqual(others(engine.readBankFile(await fixture("../paypal.csv"))), [null, null, null]);
});
test("VR Bank CSV gets the other party's IBAN on top of the server's reader, whose ids stay as they were", async () => {
  const text = (await fixture("volksbank.csv")).toString("utf8").replace(/^\uFEFF/, "");
  const file = engine.readBankText(text);
  assert.equal(file.bank?.id, "volksbank");
  assert.deepEqual(others(file), ["DE96100500000000123456", null, null, "DE34701500000000246810"]);
  const server = parseVrBankCsv(text).transactions;
  // The same ids as the server's reader, except the repeated booking's own id (see the VR Bank test above).
  assert.deepEqual(ids(file).filter((_, i) => i !== 2), server.map((t) => t.externalId).filter((_, i) => i !== 2));
  assert.ok(server.every((t) => !("counterpartyIban" in t)), "the server's reader is unchanged");
});

test("a Sparda-Bank's export is the VR banks' layout: read with the server's ids, its account named after the Sparda-Bank", async () => {
  const text = (await fixture("volksbank.sparda.csv")).toString("utf8").replace(/^﻿/, "");
  const file = engine.readBankText(text);
  assert.equal(file.bank?.id, "volksbank");
  assert.equal(file.account?.name, "Sparda-Bank ••3000");
  assert.equal(file.account?.iban, "DE89370400440532013000");
  assert.deepEqual(ids(file), parseVrBankCsv(text).transactions.map((t) => t.externalId));
  assert.deepEqual(others(file), [null, null, "DE96100500000000123456", null, "DE34701500000000246810", null]);
  assert.deepEqual(json(bundled.readBankText(text)).account, json(file.account));

  // Lines above the table take the other reader; the account is named the same there.
  const below = engine.readBankText(`Umsatzanzeige;\n\n${text}`);
  assert.equal(below.account?.name, "Sparda-Bank ••3000");
  assert.deepEqual(below.transactions.map((t) => t.amount), file.transactions.map((t) => t.amount));

  // A VR bank's file keeps the name the server gives it; only "Sparda-Bank" in the bank's own column renames.
  assert.equal(engine.readBankText((await fixture("volksbank.csv")).toString("utf8")).account?.name, "VR Bank ••2122");
  const vr = text.replaceAll("Sparda-Bank West eG", "Fiktive Volksbank eG");
  assert.equal(engine.readBankText(vr).account?.name, "VR Bank ••3000");
  assert.deepEqual(ids(engine.readBankText(vr)), ids(file), "the bank's name is not part of an id");
  const elsewhere = text.replace("Abo Dezember 2025", "Abo Sparda-Bank Dezember 2025").replaceAll("Sparda-Bank West eG", "Fiktive Volksbank eG");
  assert.equal(engine.readBankText(elsewhere).account?.name, "VR Bank ••3000");
});

// ── Detection ──────────────────────────────────────────────────────────────────────────────────────────────

test("detects CAMT, MT940, PayPal, known and unknown CSVs, and refuses ZIP archives", async () => {
  assert.deepEqual(engine.detectBankFile((await fixture("camt053-v08.xml")).toString()), { format: "camt", message: "camt.053.001.08" });
  assert.deepEqual(engine.detectBankFile((await fixture("mt940.sta")).toString()), { format: "mt940" });
  assert.equal(engine.detectBankFile((await fixture("../paypal.csv")).toString()).format, "paypal");
  const unknown = engine.detectBankFile(unknownCsv(ROWS));
  assert.deepEqual(unknown, { format: "csv", separator: ";", headerRow: 2 });
  assert.throws(() => engine.readBankFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0])), { code: "zip" });
  assert.throws(() => engine.readBankText("<html></html>"), { code: "camt" });
  assert.throws(() => engine.readBankText("just some words\nand more words\n"), { code: "noTable" });
});

// ── Unknown CSVs ───────────────────────────────────────────────────────────────────────────────────────────

test("an unknown CSV comes back with a guessed layout to confirm, and is read with it once confirmed", () => {
  const bytes = utf8(unknownCsv(ROWS));
  const first = engine.readBankFile(bytes);
  assert.equal(first.transactions.length, 0);
  const guess = first.needsLayout!;
  assert.deepEqual(guess.layout?.columns, { date: 0, counterparty: [1], text: [2], amount: 3, balance: 4 });
  assert.equal(guess.confidence, 1);
  assert.equal(guess.preview.length, 4);
  // The app saves the confirmed layout as JSON and passes it back with the next file.
  const saved = JSON.parse(JSON.stringify({ ...guess.layout, name: "Fiktivbank" }));
  const second = engine.readBankFile(bytes, [saved]);
  assert.equal(second.needsLayout, undefined);
  assert.deepEqual(second.transactions, guess.preview);
  assert.equal(second.account?.name, "Fiktivbank");
  assert.deepEqual(json(bundled.readBankFile(bytes, [saved])), json(second));
});

for (const { name, iban, text, amount } of [
  { name: "landlord", iban: "DE09000000000000000001", text: "Miete", amount: "-850,00" },
  { name: "employer", iban: "DE79000000000000000002", text: "Lohn", amount: "1900,00" },
]) {
  test(`a repeated ${name}'s IBAN in a sparse unknown CSV belongs to the counterparty`, () => {
    const bytes = utf8([
      "Datum;Empfänger;Verwendungszweck;IBAN;Betrag",
      `02.04.2026;Fiktiv Büro;${text};${iban};${amount}`,
      "05.04.2026;Fiktiv Markt;Einkauf;;-20,00",
      `02.05.2026;Fiktiv Büro;${text};${iban};${amount}`,
    ].join("\n"));
    const layout = engine.readBankFile(bytes).needsLayout?.layout;
    assert.ok(layout);
    assert.equal(layout.columns.accountIban, undefined);
    assert.equal(layout.columns.iban, 3);
    const confirmed = engine.readBankFile(bytes, [layout]);
    assert.equal(confirmed.account?.iban, undefined);
    assert.deepEqual(confirmed.transactions.map((row) => row.counterpartyIban), [iban, undefined, iban]);
  });
}

test("a sparse plain IBAN column is guessed as the counterparty even when it contains the account's own IBAN", () => {
  const giro = "DE09000000000000000001", savings = "DE79000000000000000002";
  const bytes = utf8([
    "Datum;Empfänger;Verwendungszweck;IBAN;Betrag",
    `02.04.2026;Fiktiv Tagesgeld;Umbuchung;${giro};-100,00`,
    "05.04.2026;Fiktiv Markt;Einkauf;;-20,00",
  ].join("\n"));
  const layout = engine.readBankFile(bytes).needsLayout?.layout;
  assert.ok(layout);
  const confirmed = engine.readBankFile(bytes, [layout]);
  assert.equal(confirmed.account?.iban, undefined);
  assert.equal(confirmed.transactions[0].counterpartyIban, giro);
  const outgoing = {
    account: "giro", accountIban: confirmed.account?.iban, counterpartyIban: confirmed.transactions[0].counterpartyIban,
    description: confirmed.transactions[0].description, amount: -100, date: "2026-04-02",
  };
  const incoming = { account: "savings", accountIban: savings, description: "Umbuchung", amount: 100, date: "2026-04-02" };
  assert.deepEqual(engine.ownTransfers([outgoing, incoming]), [{ rule: "accounts", pairedWith: 1 }, { rule: "accounts", pairedWith: 0 }]);
});

test("the guess finds debit and credit columns, an S/H marker, English numbers and dates, and the balance", () => {
  const debitCredit = engine.guessCsvLayout(["Datum;Wertstellung;Empfänger;Zweck;Ausgang;Eingang;Kontostand",
    "02.02.2026;02.02.2026;Märchenbäckerei;Brötchen;3,20;;996,80",
    "05.02.2026;06.02.2026;Fiktivbüro;Erstattung;;23,45;1.020,25"].join("\n"));
  assert.deepEqual(debitCredit.layout?.columns, { date: 0, valueDate: 1, debit: 4, credit: 5, counterparty: [2], text: [3], balance: 6 });
  assert.deepEqual(debitCredit.preview.map((t) => t.amount), ["-3.20", "23.45"]);
  const marker = engine.guessCsvLayout(["Tag;Vorgang;Umsatz;S/H", "02.02.2026;Kartenzahlung Fiktiv Markt;12,00;S",
    "03.02.2026;Gutschrift Fiktivbüro;20,00;H"].join("\n"));
  assert.equal(marker.layout?.columns.sign, 3);
  assert.deepEqual(marker.preview.map((t) => t.amount), ["-12.00", "20.00"]);
  // No header words for the amount: the column the balance moves by is the amount.
  const english = engine.guessCsvLayout(['Posted,Merchant,Col A,Col B', '13/02/2026,"Fiktiv Shop, Ltd",-1.50,"1,000.00"',
    '14/02/2026,Fiktiv Cafe,-2.25,997.75', '15/02/2026,Fiktiv Payroll,"2,000.00","2,997.75"'].join("\n"));
  assert.equal(english.layout?.numberFormat, "en");
  assert.equal(english.layout?.dateFormat, "DD/MM/YYYY");
  assert.equal(english.layout?.columns.balance, 3);
  assert.deepEqual(english.preview.map((t) => t.amount), ["-1.50", "-2.25", "2000.00"]);
});
test("without header words, the balance tells money out from money in", () => {
  // Columns A and B are never filled in the same row; the balance falls by A and rises by B.
  const guess = engine.guessCsvLayout(["Datum;Text;A;B;Stand", "02.02.2026;Fiktiv Markt;12,00;;988,00",
    "03.02.2026;Fiktiv Werke GmbH;;100,00;1.088,00", "04.02.2026;Fiktiv Cafe;3,50;;1.084,50"].join("\n"));
  assert.equal(guess.layout?.columns.debit, 2);
  assert.equal(guess.layout?.columns.credit, 3);
  assert.equal(guess.layout?.columns.balance, 4);
  assert.deepEqual(guess.preview.map((t) => t.amount), ["-12.00", "100.00", "-3.50"]);
  assert.ok(!guess.unsure.includes("amount"));
});
test("a file without a header row is guessed, confirmed and read again by its shape", () => {
  const text = ["03.02.2026;Fiktiv Markt Einkauf;-23,17;'DE53300209000000556677'",
    "04.02.2026;Fiktiv Werke Gehalt;1.800,00;'DE53300209000000556677'"].join("\n");
  const first = engine.readBankText(text);
  const guess = first.needsLayout!;
  assert.equal(guess.headerRow, -1);
  assert.deepEqual(guess.layout?.header, []);
  assert.deepEqual(guess.columns.map((c) => c.header), ["Column 1", "Column 2", "Column 3", "Column 4"]);
  assert.equal(guess.layout?.columns.accountIban, 3); // the same IBAN in every row: the account's own
  const again = engine.readBankText(text, [guess.layout!]);
  assert.deepEqual(again.transactions.map((t) => t.amount), ["-23.17", "1800.00"]);
  assert.equal(again.account?.iban, "DE53300209000000556677");
});
test("the guess says what it is unsure of and what is missing", () => {
  const unsigned = engine.guessCsvLayout(["Datum;Text;Wert in Euro", "02.02.2026;Fiktiv Markt;12,00", "03.02.2026;Fiktiv Cafe;3,50"].join("\n"));
  assert.ok(unsigned.unsure.includes("sign"));
  assert.ok(unsigned.confidence < 0.8);
  const noAmount = engine.guessCsvLayout(["Datum;Text;Notiz", "02.02.2026;Fiktiv Markt;Brot", "03.02.2026;Fiktiv Cafe;Kaffee"].join("\n"));
  assert.equal(noAmount.layout, null);
  assert.deepEqual(noAmount.missing, ["amount"]);
  assert.deepEqual(noAmount.columns.map((c) => c.kind), ["date", "text", "text"]);
  const ambiguous = engine.guessCsvLayout(["Date;Payee;Amount", "02/03/2026;A;-1,00", "02/03/2026;B;-2,00"].join("\n"));
  assert.ok(ambiguous.unsure.includes("dateFormat"));
});
test("readCsv refuses a file whose header does not match the layout", () => {
  const guess = engine.guessCsvLayout(unknownCsv(ROWS));
  assert.throws(() => engine.readCsv("Other;Header;Row\n01.02.2026;x;1,00\n", guess.layout!), { code: "headerMismatch" });
});

// ── Fixtures: every file has its stored answer, in Node and in the bundle, in UTF-8 and Windows-1252 ────────

for (const name of await bankFixtures()) {
  if (name === "comdirect.sections.csv") {
    test("comdirect.sections.csv: refuse the unsafe frozen answer that omitted the Visa account", async () => {
      // Keep the old answer byte for byte for Claude's review. It describes only the first account.
      const expected = JSON.parse(await readFile(new URL(`fixtures/banks/${name}.expected.json`, import.meta.url), "utf8"));
      assert.equal(expected.transactions.length, 3);
      assert.equal(expected.skipped, 8);
      const bytes = await fixture(name);
      assert.throws(() => engine.readBankFile(bytes), { code: "unknown" });
      assert.throws(() => bundled.readBankFile(bytes), { code: "unknown" });
    });
    continue;
  }
  test(`fixture ${name}: the stored answer, in Node and in the bundled engine`, async () => {
    const expected = JSON.parse(await readFile(new URL(`fixtures/banks/${name}.expected.json`, import.meta.url), "utf8"));
    assert.deepEqual(await fixtureAnswer(name), expected);
    const bytes = new Uint8Array(await fixture(name));
    if (!("error" in expected)) assert.deepEqual(json(bundled.readBankFile(bytes)), expected);
    // The same file as a Windows-1252 export reads the same (where all its characters exist in Windows-1252).
    const win = windows1252(Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, ""));
    if (win && !("error" in expected) && /[^\x00-\x7f]/.test(Buffer.from(bytes).toString("utf8")) && !name.endsWith(".xml")) {
      assert.deepEqual({ ...json(engine.readBankFile(win)), encoding: "utf-8" }, expected);
    }
  });
}

test("every known bank layout has a fixture, read as that bank (variants too), and names its sources", async () => {
  const names = await bankFixtures();
  const ids = new Set(engine.BANK_PROFILES.map((p) => p.id));
  assert.equal(ids.size, engine.BANK_PROFILES.length, "profile ids repeat");
  for (const profile of engine.BANK_PROFILES) {
    assert.ok(profile.sources.length > 0, `${profile.id} names no source`);
    assert.ok(names.includes(`${profile.id}.csv`), `no fixture for ${profile.id}`);
  }
  // <profile>.csv and <profile>.<variant>.csv
  for (const name of names.filter((n) => ids.has(n.split(".")[0]) && n !== "comdirect.sections.csv")) {
    const id = name.split(".")[0];
    const file = engine.readBankFile(await fixture(name));
    assert.equal(file.bank?.id, id, `${name} was read as ${file.bank?.id ?? "unknown"}`);
    assert.ok(file.transactions.length >= 2, `${name}: ${file.transactions.length} payments`);
    assert.equal(new Set(file.transactions.map((t) => t.externalId)).size, file.transactions.length, `${name}: ids repeat`);
    assert.ok(file.transactions.every((t) => /^-?\d+\.\d{2,}$/.test(t.amount)), `${name}: amounts`);
  }
});
