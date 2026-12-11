// MT940 (SWIFT customer statement), as German banks fill it.
// Sources: SWIFT MT940 field layout (:20: :25: :28C: :60F: :61: :86: :62F:), and the German banking industry's
// rules for the :86: field, DFÜ-Abkommen Anlage 3, "Spezifikation der Datenformate", chapter on MT940
// (ebics.de): a three-digit transaction code (GVC), then subfields marked "?NN": ?00 booking text, ?10 primanota,
// ?20–?29 and ?60–?63 payment text, ?30 BIC or bank code, ?31 IBAN or account number, ?32–?33 name,
// ?34 text key extension. SEPA payments put "EREF+", "MREF+", "CRED+", "SVWZ+" (the payment text) and so on
// into the payment text (see sepaPaymentText).
//
// MT942 (intraday, with bookings not yet booked) has :34F: and :13D:; those statements are skipped.
// Ids: a hash of the booking's :61: and :86: lines plus its occurrence number (MT940's references are not
// reliable ids: the customer reference is mostly "NONREF" and the bank reference is optional).
import { currencyCode } from "../../import/util.js";
import { bookingIds } from "./ids.js";
import { accountName, BankFileError, findIban } from "./table.js";
import { addAmounts, cleanText, negate, normalizeIban, parseAmountStrict, parseDate, sameAmount, sepaPaymentText, statementProblem } from "./values.js";
import type { BankAccount, BankFile, BankTxn, StatementProblem } from "./types.js";

type Field = { tag: string; value: string };

// Splits the text into ":tag:" fields; continuation lines stay with their field.
function fields(text: string): Field[] {
  const out: Field[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const m = /^:(\d{2}[A-Z]?):(.*)$/.exec(line);
    if (m) out.push({ tag: m[1], value: m[2] });
    else if (/^-}?\s*$/.test(line) || line.startsWith("{")) out.push({ tag: "end", value: "" });
    else if (out.length > 0 && out[out.length - 1].tag !== "end") out[out.length - 1].value += `\n${line}`;
  }
  return out;
}

// YYMMDD → YYYY-MM-DD (years 2000–2099, as German MT940 files are recent).
function date6(value: string): string | null {
  return /^\d{6}$/.test(value) ? parseDate(`20${value}`, "YYYYMMDD") : null;
}

// "12,34" or "12," → canonical amount.
const amountOf = (value: string) => parseAmountStrict(value.endsWith(",") ? `${value}00` : value, "de");

// :60F: / :60M: / :62F: / :62M: "C240101EUR1234,56" → signed amount.
type Balance = { amount: string; currency: string };
type BalanceField = { balance: Balance | null; day: string | null; intermediate: boolean };
type StatementChain = { start: string | null; end: string | null; days: (string | null)[] };
function balanceOf(value: string): Balance | null {
  const m = /^([CD])(\d{6})([A-Za-z]{3})([\d,]+)$/.exec(value);
  const amount = m ? amountOf(m[4]) : null;
  if (!m || !amount) return null;
  return { amount: m[1] === "D" ? negate(amount) : amount, currency: currencyCode(m[3])! };
}

// :61: value date, optional entry date (MMDD), C/D/RC/RD, optional funds code, amount, type, references.
const LINE_61 = /^(\d{6})(\d{4})?(RC|RD|C|D)([A-Z])?(\d+,\d*)([NFS][A-Z0-9]{3})(.*)$/;

function bookingDay(valueDate: string, entry: string | undefined): string | null {
  if (!entry) return valueDate;
  let year = +valueDate.slice(0, 4);
  const valueMonth = +valueDate.slice(5, 7), month = +entry.slice(0, 2);
  if (month - valueMonth > 6) year--; // booked in December, value date in January
  if (valueMonth - month > 6) year++; // booked in January, value date in December
  return parseDate(`${year}-${entry.slice(0, 2)}-${entry.slice(2, 4)}`, "YYYY-MM-DD");
}

// Joins text subfields: a full 27-character subfield was cut mid-text, so the next one follows directly.
function joinSubfields(parts: string[]): string {
  let text = "";
  parts.forEach((part, i) => { text += (i > 0 && parts[i - 1].length < 27 ? " " : "") + part; });
  return text.replace(/\s+/g, " ").trim();
}

type Details = { kind: string; text: string; name: string; iban: string | null };

function details86(value: string): Details {
  const joined = value.replace(/\n/g, "");
  const m = /^(\d{3})(\D)/.exec(joined);
  if (!m) return { kind: "", text: cleanText(joined), name: "", iban: null };
  const separator = m[2];
  const sub = new Map<string, string>();
  const parts = joined.slice(4).split(new RegExp(`\\${separator}(\\d{2})`));
  for (let i = 1; i < parts.length; i += 2) sub.set(parts[i], (sub.get(parts[i]) ?? "") + parts[i + 1]);
  const codes = (from: number, to: number) => {
    const out: string[] = [];
    for (let n = from; n <= to; n++) if (sub.has(String(n))) out.push(sub.get(String(n))!);
    return out;
  };
  const purpose = joinSubfields([...codes(20, 29), ...codes(60, 63)]);
  return {
    kind: cleanText(sub.get("00")),
    text: sepaPaymentText(purpose),
    name: joinSubfields(codes(32, 33)),
    iban: normalizeIban(sub.get("31") ?? ""), // ?31 holds an IBAN or an old account number; only an IBAN counts
  };
}

export function readMt940(text: string): BankFile {
  const list = fields(text);
  if (!list.some((f) => f.tag === "61") && !list.some((f) => f.tag === "20")) {
    throw new BankFileError("mt940", "This file is not an MT940 statement.");
  }
  type Pending = Omit<BankTxn, "externalId"> & { idFields: string };
  const transactions: Pending[] = [];
  let iban: string | undefined, accountNumber = "", currency = "EUR", skipped = 0;
  let statement = -1;
  const openings = new Map<number, BalanceField>(), closings = new Map<number, BalanceField>();
  const accountIds = new Set<string>(), unreadableStatements = new Map<number, number>();
  const pageAccounts = new Map<number, string>();
  const bookings = new Map<number, Pending[]>();
  const dates = new Map<number, (string | null)[]>();
  const fundsCodes = new Map<number, Set<string>>();
  const intradayStatements = new Set<number>();
  // Classify the whole statement even if the intraday tag follows a :61: line.
  for (const { tag } of list) {
    if (tag === "20") statement++;
    if (tag === "34F" || tag === "13D" || tag === "13") intradayStatements.add(statement);
  }
  statement = -1;
  let last: Pending | null = null;

  function noteDay(day: string | null) {
    const days = dates.get(statement) ?? [];
    days.push(day);
    dates.set(statement, days);
  }

  for (const field of list) {
    if (field.tag === "20") { statement++; last = null; continue; }
    if (field.tag === "end") { last = null; continue; }
    if (field.tag === "25") {
      const value = field.value.trim();
      const accountID = value.replace(/\s/g, "").toUpperCase();
      accountIds.add(accountID);
      pageAccounts.set(statement, accountID);
      iban ??= findIban(value);
      accountNumber ||= value.split("/").pop()!.replace(/[^0-9]/g, "");
    } else if (field.tag === "60F" || field.tag === "60M" || field.tag === "62F" || field.tag === "62M") {
      const value = field.value.split("\n", 1)[0].trim();
      const balance = balanceOf(value);
      const entry = { balance, day: date6(value.slice(1, 7)), intermediate: field.tag.endsWith("M") };
      if (field.tag.startsWith("60")) {
        openings.set(statement, entry);
        if (balance) currency = balance.currency;
      } else {
        closings.set(statement, entry);
        last = null;
      }
    } else if (field.tag === "61") {
      last = null;
      const [first] = field.value.split("\n");
      if (intradayStatements.has(statement)) { skipped++; continue; }
      const line = first.trim();
      const m = LINE_61.exec(line);
      const dateFields = /^(\d{6})(\d{4})?/.exec(line);
      const valueDate = dateFields ? date6(dateFields[1]) : null;
      const day = valueDate ? bookingDay(valueDate, dateFields?.[2]) : null;
      noteDay(day);
      const amount = m ? amountOf(m[5]) : null;
      if (!m || !valueDate || !day || !amount) {
        skipped++;
        unreadableStatements.set(statement, (unreadableStatements.get(statement) ?? 0) + 1);
        continue;
      }
      if (m[4]) {
        const codes = fundsCodes.get(statement) ?? new Set<string>();
        codes.add(m[4]);
        fundsCodes.set(statement, codes);
      }
      const debit = m[3] === "D" || m[3] === "RC"; // RC: a credit reversed
      last = {
        bookingDate: `${day}T00:00:00.000Z`,
        valueDate: `${valueDate}T00:00:00.000Z`,
        amount: debit ? negate(amount) : amount,
        currency,
        description: "(no description)",
        counterparty: null,
        raw: { ":61:": field.value, ":86:": "" },
        idFields: field.value.trim(),
      };
      transactions.push(last);
      const own = bookings.get(statement) ?? [];
      own.push(last);
      bookings.set(statement, own);
    } else if (field.tag === "86" && last) {
      const d = details86(field.value);
      last.description = d.text || d.kind || d.name || "(no description)";
      last.counterparty = d.name || null;
      if (d.iban) last.counterpartyIban = d.iban;
      (last.raw as Record<string, string>)[":86:"] = field.value;
      last.idFields += `\u001f${field.value.replace(/\s+/g, " ").trim()}`;
      last = null;
    }
  }

  // Every page points to its chain, including pages that contain no bookings.
  const chains = new Map<number, StatementChain>();
  const pagesAfterGap = new Set<number>();
  let previous: { accountID?: string; closing?: BalanceField; chain: StatementChain } | undefined;
  for (let index = -1; index <= statement; index++) {
    if (intradayStatements.has(index)) continue;
    const opening = openings.get(index), closing = closings.get(index);
    const priorClosing = previous?.closing;
    const accountID = pageAccounts.get(index);
    let chain: StatementChain = {
      start: opening?.intermediate ? null : opening?.day ?? null, end: null, days: [],
    };
    if (previous && accountID && previous.accountID === accountID
        && priorClosing?.intermediate && priorClosing.balance && opening?.intermediate && opening.balance) {
      chain = previous.chain;
      if (priorClosing.balance.currency !== opening.balance.currency
          || !sameAmount(priorClosing.balance.amount, opening.balance.amount)) pagesAfterGap.add(index);
    }
    chain.end = closing?.intermediate ? null : closing?.day ?? null;
    for (const day of dates.get(index) ?? []) chain.days.push(day);
    chains.set(index, chain);
    previous = { accountID, closing, chain };
  }

  const statementProblems: StatementProblem[] = [];
  let skippedBookedCount = 0;
  for (let index = -1; index <= statement; index++) {
    if (intradayStatements.has(index)) continue;
    const openingField = openings.get(index), closingField = closings.get(index);
    const opening = openingField?.balance, closing = closingField?.balance;
    const own = bookings.get(index) ?? [];
    const { start, end, days } = chains.get(index)!;
    const statementCurrency = opening?.currency ?? closing?.currency ?? own[0]?.currency;
    const unreadable = unreadableStatements.get(index) ?? 0;
    skippedBookedCount += unreadable;
    if (pagesAfterGap.has(index) || opening === null || closing === null) {
      statementProblems.push(statementProblem("mismatch", days, start, end));
      continue;
    }
    const codes = fundsCodes.get(index);
    const otherCurrency = codes && (codes.size !== 1 || !codes.has(statementCurrency?.slice(-1) ?? ""));
    if (unreadable || otherCurrency || own.some((t) => t.currency !== statementCurrency)) {
      statementProblems.push(statementProblem("skippedBooked", days, start, end));
      continue;
    }
    // A missing or differently denominated balance gives no comparable total.
    if (!opening || !closing || closing.currency !== opening.currency) continue;
    let running = opening.amount;
    const after = own.map((t) => (running = addAmounts(running, t.amount)));
    if (!sameAmount(running, closing.amount)) {
      statementProblems.push(statementProblem("mismatch", days, start, end));
      continue;
    }
    // Only a final closing in a single-account file in booking order certifies per-booking balances.
    if (closingField?.intermediate || accountIds.size > 1 || opening.currency !== currency
        || !own.every((t, i) => i === 0 || own[i - 1].bookingDate <= t.bookingDate)) continue;
    own.forEach((t, i) => {
      t.balance = after[i];
      t.balanceChecked = true;
    });
  }

  const ids = bookingIds(transactions.map((t) => t.idFields));
  const account: BankAccount = { name: iban ? accountName("Bank", iban) : accountNumber ? `Bank ••${accountNumber.slice(-4)}` : "Bank", currency };
  if (iban) account.iban = iban;
  return {
    format: "mt940",
    account,
    transactions: transactions.map(({ idFields: _, ...t }, i) => ({ externalId: ids[i], ...t })),
    skipped,
    ...(skippedBookedCount ? { skippedBookedCount } : {}),
    ...(statementProblems.length ? { statementProblems } : {}),
  };
}
