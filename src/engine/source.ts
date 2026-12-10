// Stored payments → the dashboard's source (DashboardSource), the step before buildDashboard. Pure: inputs in,
// result out, no clock. The server runs it on its database rows (src/data/queries.ts → getDashboardSource, which
// applies its icons and colours first); the iPhone app runs it on the payments it stores.
import type { Category, Month, PaymentLink } from "../data/dashboard.js";
import type { DashboardSource, SourceTxn } from "./dashboard.js";
import { foldPaypalConversions, isPaypalBankFunding } from "./paypal.js";
import { daysInMonth, parseDay } from "./dates.js";
import { cashView, countReceipts, withReceiptRows, type ReceiptRow } from "./receipts/count.js";
import { countPaybacks } from "./paybacks.js";
import { accountBalanceSeries } from "./balances.js";
import { currencyCode } from "../import/util.js";

/** One stored payment, as plain JSON. */
export type SourcePayment = {
  /** The stored payment's id; the dashboard's transactions carry it. */
  id: string;
  /** The export's own id; PayPal's currency conversions name their purchase by it. */
  externalId: string;
  /** Stable account identity. Older callers without it share one legacy account. */
  accountId?: string | null;
  /** Bank statement order within this account/day, ascending; never import time or database id. */
  statementOrder?: number | null;
  /** Booking date: `YYYY-MM-DD`, or a UTC ISO timestamp (its first ten characters are the day). */
  date: string;
  /** Negative = money out, in `currency`. */
  amount: number;
  /** ISO currency code. Older JSON without it is read as EUR. */
  currency: string;
  /** The account's balance after this payment, when the export gives one (banks do, PayPal does not). */
  balance?: number | null;
  description: string;
  counterparty?: string | null;
  city?: string | null;
  /** The export's original row (PayPal's conversion and funding rows are recognised by it). */
  raw?: unknown;
  /** The category's name (one of `categories`), or null while it has none. */
  category: string | null;
  /** Names of the extra ("Add") categories it is also listed under; its amount is never counted twice. */
  tags?: string[];
  /** Hand-made links from money in to stored money out, in euros (positive, whole cents). */
  paysBack?: PaymentLink[];
};

/** A category on the person's list, with its look. */
export type SourceCategory = {
  name: string; icon: string; color: string; excludeFromTotals: boolean;
  /** Its home side for category choices; without it the category's net decides. Ignored for transfers. */
  side?: "spend" | "income";
  /** Also offered for the other direction of money. Ignored for transfers (already offered both ways). */
  otherSide?: boolean;
};

/** A stored receipt (brief 30) or cash entry typed in by hand (brief 32), as plain JSON. */
export type SourceReceipt = {
  id: string;
  /** The purchase day, `YYYY-MM-DD`. */
  date: string;
  /** The amount paid, in `currency`; a cash receipt in another currency arrives with its euro amount from the app. */
  total: number;
  currency: string;
  method: "card" | "cash";
  /** The category's name (one of `categories`), or null while it has none. */
  category: string | null;
  shop: string | null;
  /** The bank payment it is joined to; null while it has none. */
  paymentId: string | null;
  /**
   * "out" (the default): money spent. "in": cash received (a gift, money from selling something), only with
   * `method: "cash"`; it counts as money in and is a source of cash, like a withdrawal.
   */
  direction?: "out" | "in" | null;
  /** "receipt" (the default): read from a receipt. "manual": typed in by hand. Used for display labels. */
  kind?: "receipt" | "manual" | null;
  /**
   * Cash out only: the source it was paid from, a withdrawal's payment id or a cash-received entry's id; null or left
   * out: automatic. An id that names no source is ignored (./receipts/count.ts).
   */
  paidFrom?: string | null;
};

export type DashboardSourceInput = {
  transactions: readonly SourcePayment[];
  categories: readonly SourceCategory[];
  /** Today's calendar day as `YYYY-MM-DD`: the current month is partial and counts up to this day. */
  today: string;
  /**
   * Receipts and cash entries (./receipts/count.ts says how they count). Without them nothing changes;
   * with them (also none) the source gets the Cash page (`cash`) and its withdrawals are marked `cashWithdrawal`.
   */
  receipts?: readonly SourceReceipt[];
  /** False: linked paybacks stay linked but come off no total; both payments count as booked. Default true. */
  subtractPaybacks?: boolean;
};

/** The entry for payments without a category. The server's own look for the name follows it (CAT_META). */
export const UNCATEGORISED: Readonly<Category> = Object.freeze({ name: "Uncategorised", icon: "CircleHelp", color: "#9ca3af", kind: "spend" });
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

// The server's rows arrive ordered by booking date; the phone's may not. A stable sort leaves rows already in
// order exactly as they are, so the server's numbers do not change.
const byDate = (a: SourcePayment, b: SourcePayment) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

function checked(transactions: readonly SourcePayment[]): SourcePayment[] {
  for (const p of transactions) {
    if (!parseDay(p.date)) throw new Error(`Payment ${p.id}: the date is not an ISO date (YYYY-MM-DD)`);
    if (typeof p.amount !== "number" || !Number.isFinite(p.amount)) throw new Error(`Payment ${p.id}: the amount is not a number`);
  }
  return [...transactions].sort(byDate);
}

// What the dashboard counts: PayPal's bank-funding rows left out, foreign-currency purchases at their euro cost.
const counted = (ordered: SourcePayment[]) => foldPaypalConversions(ordered.filter((p) => !isPaypalBankFunding(p)));
// Payments stored before the readers wrote codes in capitals may still say "eur": that is the euro, too.
const foreignCurrency = (p: SourcePayment) => {
  const code = currencyCode(p.currency);
  return code === undefined || code === "EUR" ? undefined : code;
};

/** PayPal purchases in a foreign currency that have no euro conversion row (their export ids), for a warning. */
export function unmatchedPaypalConversions(transactions: readonly SourcePayment[]): string[] {
  return counted(checked(transactions)).unmatched;
}

export function buildDashboardSource(input: DashboardSourceInput): DashboardSource {
  const today = parseDay(input.today);
  if (!today) throw new Error("today is not an ISO date (YYYY-MM-DD)");
  const ordered = checked(input.transactions);
  const stored = counted(ordered).rows;
  const paybacks = countPaybacks(input.transactions, stored, input.categories, input.subtractPaybacks !== false);
  const storedPayments = new Set(stored);
  // Receipts and cash entries (the phone's; the server never sends them, so its source stays as it was).
  const fromReceipts = input.receipts
    ? countReceipts(stored.filter((p) => foreignCurrency(p) === undefined), input.receipts,
      new Set(input.transactions.map((p) => p.id)))
    : null;
  const payments: ReceiptRow[] = fromReceipts?.rows.length ? withReceiptRows(stored, fromReceipts.rows) : stored;

  // A payment counts under its category; with none (or a name not on the list) it is "Uncategorised".
  const known = new Set(input.categories.map((c) => c.name));
  const nameOf = (category: string | null | undefined) => (category != null && known.has(category) ? category : null);
  const categoryOf = (p: SourcePayment) => nameOf(p.category);

  // --- per-category net, to classify income vs spend (transfer = excludeFromTotals) ---
  const net = new Map<string, number>();
  let hasUncategorised = false;
  for (const p of payments) {
    const category = categoryOf(p);
    if (category === null) hasUncategorised = true;
    if (foreignCurrency(p) !== undefined) continue;
    const name = category ?? UNCATEGORISED.name;
    const amount = (storedPayments.has(p) ? paybacks.marks.get(p.id)?.counted : undefined) ?? p.amount;
    // A zero-cent net must stay zero, independent of stored row order.
    net.set(name, (net.get(name) ?? 0) + Math.round(amount * 100));
  }
  const categories: Category[] = input.categories.map((c) => ({
    name: c.name, icon: c.icon, color: c.color,
    kind: c.excludeFromTotals ? "transfer" : c.side ?? ((net.get(c.name) ?? 0) > 0 ? "income" : "spend"),
    ...(c.otherSide && !c.excludeFromTotals ? { otherSide: true as const } : {}),
  }));
  if (hasUncategorised && !known.has(UNCATEGORISED.name)) categories.push({ ...UNCATEGORISED });

  // --- transactions in the flat shape the dashboard expects ---
  const transactions: SourceTxn[] = payments.map((p) => ({
    id: p.id,
    date: p.date.slice(0, 10),
    amount: p.amount,
    categoryName: categoryOf(p) ?? UNCATEGORISED.name,
    tags: [...(p.tags ?? [])], // extra ("Add") categories: shown there, never re-summed into totals
    place: p.counterparty || p.description,
    city: p.city ?? "",
    ...(foreignCurrency(p) !== undefined ? { uncountedCurrency: foreignCurrency(p) } : {}),
    // Receipts only (briefs 30, 32): marks only when receipts are given, so the server's JSON stays as it was.
    ...(p.receiptId !== undefined ? { receiptId: p.receiptId } : {}),
    ...(p.provisional ? { provisional: true } : {}),
    ...(p.coveredBy ? { coveredBy: [...p.coveredBy] } : {}),
    ...(fromReceipts?.withdrawals.has(p) ? { cashWithdrawal: true } : {}),
    // Apply only to stored payments, even if a receipt happens to have the same id.
    ...(storedPayments.has(p) ? paybacks.marks.get(p.id) : undefined),
  }));

  // --- month list spanning the data range; the current month is partial ---
  const months: Month[] = [];
  if (payments.length) {
    const first = parseDay(payments[0].date)!;
    const last = parseDay(payments[payments.length - 1].date)!;
    let y = first.y, m = first.m - 1; // m: 0–11 from here on, as in Month
    while (y < last.y || (y === last.y && m <= last.m - 1)) {
      const isCurrent = y === today.y && m === today.m - 1;
      months.push({
        key: `${y}-${pad(m + 1)}`,
        label: `${MONTH_ABBR[m]} ${y}`,
        short: MONTH_ABBR[m],
        year: y, month: m,
        days: isCurrent ? today.d : daysInMonth(y, m + 1),
        partial: isCurrent,
      });
      m++; if (m > 11) { m = 0; y++; }
    }
  }

  // Balances use original bookings, before funding, currency, receipt or spending adjustments.
  const balances = accountBalanceSeries(input.transactions, months);

  return {
    categories, months, transactions, ...balances,
    databaseCategoryNames: input.categories.map((c) => c.name),
    // The Cash page (brief 32): a view, counted nowhere.
    ...(fromReceipts ? { cash: cashView(fromReceipts, (category) => nameOf(category) ?? UNCATEGORISED.name) } : {}),
    ...(paybacks.ignored.length ? { paybacksIgnored: paybacks.ignored } : {}),
  };
}
