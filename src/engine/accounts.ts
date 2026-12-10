import type { BalanceUncertainDay, Month, Totals } from "../data/dashboard.js";
import { reliableDayClosing } from "./balances.js";
import { dayNumber, daysInMonth, parseDay } from "./dates.js";
import { bookingDay, euroCents, type BalanceBreak, type PhoneLedger, type TypedBalance } from "./phone-ledger.js";
import { isEuro } from "../import/util.js";
import type { SourcePayment } from "./source.js";

export type AccountBalanceRow = {
  accountId: string; balanceCents: number | null; changeCents: number;
  source: "bank" | "typed" | null; sourceDay: string | null;
};
export type AccountsPoint = {
  asOf: string; knownCount: number; accountCount: number; totalCents: number | null; rows: AccountBalanceRow[];
};
export type Reconciliation = {
  bookedChangeCents: number;
  resultCents: number;
  savingsAndInvestingCents: number;
  ownTransfersCents: number;
  paybackAdjustmentCents: number;
  receiptAndCashEntriesCents: number;
  coveredCashCents: number;
  paypalFoldingTimingCents: number;
  savingsAndInvestingOutCents: number;
  savingsAndInvestingInCents: number;
  ownTransfersOutCents: number;
  ownTransfersInCents: number;
  notCountedGrossCents: number;
};
export type TransferRow = {
  paymentId: string; accountId: string; day: string; cents: number;
  kind: "savingsAndInvesting" | "ownTransfers"; transferOnly: boolean;
};
export type AccountsMonth = AccountsPoint & Reconciliation & {
  openingCents: number | null; changeSinceStartCents: number;
};
export type AccountsProjectionError = { code: "missingAccountId"; paymentId: string }
  | { code: "reconciliationMismatch"; monthKey: string };
export type AccountsProjection = {
  error?: AccountsProjectionError;
  latest: AccountsPoint;
  months: Record<string, AccountsMonth>;
  absolutePoints: { asOf: string; totalCents: number | null }[];
  changePoints: { asOf: string; changeSinceStartCents: number }[];
  transfersByMonth: Record<string, TransferRow[]>;
};

type Closing = { balanceCents: number; source: "bank" | "typed"; sourceDay: string };
type Anchor = Closing & { offset: number; segment: number };
const DAY_MS = 86_400_000;
const ordinal = (day: string) => dayNumber(parseDay(day)!);
const dayAt = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);
const monthEnd = (month: Month) => `${month.key}-${String(month.days).padStart(2, "0")}`;
const rowWithoutBalance = { balanceCents: null, source: null, sourceDay: null } as const;

type AccountsTimeline = { months: { key: string; asOf: string }[]; evidenceDays: string[]; breaks: BalanceBreak[] };

export function accountsTimeline(
  bookings: readonly SourcePayment[], ledger: PhoneLedger, dashboardMonths: readonly Month[], today: string,
): AccountsTimeline {
  const firstBooking = new Map<string, string>();
  for (const row of bookings) {
    const day = bookingDay(row);
    if (row.accountId && day <= today && isEuro(row.currency) && !firstBooking.has(row.accountId)) {
      firstBooking.set(row.accountId, day);
    }
  }
  const typedDays = ledger.accounts.flatMap(({ id, typedBalance }) => {
    const first = firstBooking.get(id);
    return first && typedBalance && parseDay(typedBalance.day) && typedBalance.day >= first && typedBalance.day <= today
      ? [typedBalance.day] : [];
  });
  const breaks = (ledger.balanceBreaks ?? []).filter(({ firstDay, lastDay }) =>
    firstDay <= today && lastDay >= firstDay && parseDay(firstDay) && parseDay(lastDay));
  // An earlier break can stop a typed anchor from carrying forward. Only its visible portion belongs on the chart.
  const breakDays = breaks.flatMap(({ accountId, firstDay, lastDay }) => {
    const first = firstBooking.get(accountId);
    if (!first || lastDay < first) return [];
    return [firstDay >= first ? firstDay : first, lastDay <= today ? lastDay : today];
  });
  const evidenceDays = [...typedDays, ...breakDays];
  const firstResultDay = dashboardMonths.length ? `${dashboardMonths[0].key}-01` : today;
  const first = [firstResultDay, ...firstBooking.values(), ...typedDays].reduce((a, b) => a < b ? a : b, today);
  const { y, m } = parseDay(first)!;
  const currentMonth = today.slice(0, 7);
  const months = [];
  for (let year = y, month = m; ; month++) {
    if (month > 12) { month = 1; year++; }
    const key = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
    const asOf = `${key}-${daysInMonth(year, month)}`;
    months.push({ key, asOf: asOf < today ? asOf : today });
    if (key >= currentMonth) break;
  }
  return { months, evidenceDays, breaks };
}

export function accountsError(asOf: string, error: AccountsProjectionError): AccountsProjection {
  return {
    error, latest: { asOf, knownCount: 0, accountCount: 0, totalCents: null, rows: [] },
    months: {}, absolutePoints: [], changePoints: [], transfersByMonth: {},
  };
}

function accountHistory(
  id: string, rows: readonly SourcePayment[], observations: ReadonlyMap<string, readonly number[]>,
  breaks: readonly BalanceBreak[], typed: TypedBalance | null | undefined, today: string,
  uncertain: BalanceUncertainDay[],
) {
  const openingDay = ordinal(bookingDay(rows[0]));
  const lastDay = ordinal(today);
  const typedDate = typed?.currency === "EUR" && Number.isSafeInteger(typed.cents) ? parseDay(typed.day) : null;
  const typedDay = typedDate ? dayNumber(typedDate) : null;
  // Carry an earlier typed anchor to the first booking without allocating invisible days.
  const earlierAnchor: Anchor | undefined = typed && typedDay !== null && typedDay < openingDay
    && !breaks.some((gap) => gap.lastDay > typed.day && gap.firstDay < bookingDay(rows[0]))
    ? { balanceCents: typed.cents, offset: typed.cents, source: "typed", sourceDay: typed.day, segment: 0 } : undefined;
  const knownBreaks = new Map<number, number>();
  for (const gap of breaks) {
    const first = Math.max(ordinal(gap.firstDay), openingDay);
    const last = Math.min(ordinal(gap.lastDay), lastDay);
    if (first > last) continue;
    knownBreaks.set(first, (knownBreaks.get(first) ?? 0) + 1);
    knownBreaks.set(last + 1, (knownBreaks.get(last + 1) ?? 0) - 1);
  }
  const byDay = new Map<number, SourcePayment[]>();
  const byMonth = new Map<string, number>();
  for (const row of rows) {
    const day = ordinal(bookingDay(row));
    const month = row.date.slice(0, 7);
    const group = byDay.get(day) ?? [];
    group.push(row);
    byDay.set(day, group);
    byMonth.set(month, (byMonth.get(month) ?? 0) + euroCents(row.amount));
  }

  // At each day, subtract the cumulative movement from a closing to get the anchor's offset.
  // Within a continuous segment, all reliable anchors must give the same offset.
  const days: { offset: number; segment: number; anchor?: Anchor }[] = [];
  let running = 0, segment = 0, blocked = 0;
  let previous = earlierAnchor;
  for (let day = openingDay; day <= lastDay; day++) {
    blocked += knownBreaks.get(day) ?? 0;
    const group = byDay.get(day) ?? [];
    running += group.reduce((sum, row) => sum + euroCents(row.amount), 0);
    const hasObservation = group.some((row) => observations.has(row.id));
    const bank = hasObservation ? reliableDayClosing(group, observations) : null;
    const date = dayAt(day);
    const typedCents = typed && typedDay === day ? typed.cents : null;
    const conflict = (hasObservation && bank === null) || (bank !== null && typedCents !== null && bank !== typedCents);
    if (conflict) uncertain.push({ accountId: id, date });

    if (blocked || conflict) {
      segment++;
      previous = undefined;
      // A typed end-of-day value still gives its own closing. It can start a new segment on the far
      // side of that day, even when the day's booked history or statement order is incomplete.
      if (typedCents === null || (bank !== null && bank !== typedCents)) {
        days.push({ offset: running, segment: -1 });
        continue;
      }
    }
    const balanceCents = blocked ? typedCents : bank ?? typedCents;
    const anchor: Anchor | undefined = balanceCents === null ? undefined
      : { balanceCents, offset: balanceCents - running, source: blocked || bank === null ? "typed" : "bank",
          sourceDay: date, segment };
    if (anchor && previous && anchor.offset !== previous.offset) uncertain.push({ accountId: id, date });
    if (anchor) previous = anchor;
    days.push({ offset: running, segment, anchor });
  }

  // Keep the closest dated anchors on each side. Disagreeing anchors each prove their own closing,
  // while the intervening days cannot be located on either side of the unknown discrepancy.
  const closings: (Closing | null)[] = new Array(days.length);
  const prior: (Anchor | undefined)[] = [];
  previous = earlierAnchor;
  for (const day of days) {
    if (day.anchor) previous = day.anchor;
    prior.push(previous?.segment === day.segment ? previous : undefined);
  }
  let next: Anchor | undefined;
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i];
    if (day.anchor) next = day.anchor;
    const after = next?.segment === day.segment ? next : undefined;
    const before = prior[i];
    const anchor = day.anchor ?? (before && after && before.offset !== after.offset ? undefined : before ?? after);
    closings[i] = anchor
      ? { balanceCents: day.offset + anchor.offset, source: anchor.source, sourceDay: anchor.sourceDay }
      : null;
  }
  return {
    id, byMonth,
    closingAt: (day: string) => {
      const index = ordinal(day);
      return index < openingDay ? null : closings[index - openingDay] ?? null;
    },
  };
}

export function projectAccounts(
  bookings: readonly SourcePayment[], ledger: PhoneLedger, months: readonly Month[], timeline: AccountsTimeline, today: string,
  reconciliation: ReadonlyMap<string, Reconciliation>, transfersByMonth: Record<string, TransferRow[]>,
) {
  const byAccount = new Map<string, SourcePayment[]>();
  const euroBookings = new Map<string, SourcePayment>();
  for (const row of bookings) {
    if (!isEuro(row.currency)) continue;
    if (!row.accountId) return {
      accounts: accountsError(today, { code: "missingAccountId", paymentId: row.id }),
      balanceByDay: {}, openingBalance: null,
    };
    const rows = byAccount.get(row.accountId) ?? [];
    rows.push(row);
    byAccount.set(row.accountId, rows);
    euroBookings.set(row.id, row);
  }
  const observations = new Map<string, number[]>();
  for (const row of ledger.balanceObservations ?? []) {
    const booking = euroBookings.get(row.paymentId);
    if (row.accountId !== booking?.accountId || row.day !== bookingDay(booking)
      || !Number.isSafeInteger(row.cents)) continue;
    const values = observations.get(row.paymentId) ?? [];
    values.push(row.cents);
    observations.set(row.paymentId, values);
  }
  const typed = new Map(ledger.accounts.map((account) => [account.id, account.typedBalance]));
  const balanceUncertainDays: BalanceUncertainDay[] = [];
  const histories = [...byAccount].sort(([a], [b]) => a.localeCompare(b)).map(([id, rows]) =>
    accountHistory(id, rows, observations, timeline.breaks.filter((gap) => gap.accountId === id),
      typed.get(id), today, balanceUncertainDays));
  const balanceAt = (day: string) => {
    const values = histories.map((account) => account.closingAt(day));
    return values.length && values.every((closing) => closing !== null)
      ? values.reduce((sum, closing) => sum + closing.balanceCents, 0) : null;
  };
  const point = (day: string): AccountsPoint => {
    const month = day.slice(0, 7);
    const rows = histories.map((account) => ({
      accountId: account.id, changeCents: account.byMonth.get(month) ?? 0,
      ...(account.closingAt(day) ?? rowWithoutBalance),
    }));
    return { asOf: day, rows, accountCount: rows.length, knownCount: rows.filter((row) => row.balanceCents !== null).length,
      totalCents: balanceAt(day) };
  };

  const balanceByDay: Record<string, number | null> = {};
  const from = months.length ? ordinal(`${months[0].key}-01`) : ordinal(today);
  const before = (day: string) => balanceAt(dayAt(ordinal(day) - 1));
  const openingBalance = months.length ? before(`${months[0].key}-01`) : null;
  const monthly: AccountsProjection["months"] = {};
  let changeSinceStartCents = 0;
  for (const month of timeline.months) {
    const end = month.asOf;
    const entry = reconciliation.get(month.key)!;
    changeSinceStartCents += entry.bookedChangeCents;
    monthly[month.key] = { ...point(end), ...entry,
      openingCents: before(`${month.key}-01`), changeSinceStartCents };
  }
  if (months.length) for (let day = from; day <= ordinal(monthEnd(months.at(-1)!)); day++) {
    const date = dayAt(day);
    const balance = balanceAt(date);
    balanceByDay[date] = balance === null ? null : balance / 100;
  }
  const latest = point(today);
  const chartDays = [...new Set([...timeline.months.map((month) => month.asOf), ...timeline.evidenceDays])].sort();
  const absolutePoints = chartDays.map((asOf) => ({ asOf, totalCents: balanceAt(asOf) }));
  let bookingIndex = 0, running = 0;
  const changePoints = chartDays.map((asOf) => {
    while (bookingIndex < bookings.length && bookingDay(bookings[bookingIndex]) <= asOf) {
      const row = bookings[bookingIndex++];
      if (isEuro(row.currency)) running += euroCents(row.amount);
    }
    return { asOf, changeSinceStartCents: running };
  });
  const accounts: AccountsProjection = { latest, months: monthly, transfersByMonth, absolutePoints, changePoints };
  balanceUncertainDays.sort((a, b) => a.date.localeCompare(b.date) || (a.accountId ?? "").localeCompare(b.accountId ?? ""));
  return { accounts, balanceByDay, openingBalance: openingBalance === null ? null : openingBalance / 100,
    ...(balanceUncertainDays.length ? { balanceUncertainDays } : {}) };
}

/** Check against the Result actually published by the dashboard accumulator. */
export function reconciliationError(accounts: AccountsProjection, months: Record<string, Totals>): AccountsProjectionError | undefined {
  if (accounts.error) return accounts.error;
  for (const [key, row] of Object.entries(accounts.months)) {
    const { income, expense } = months[key] ?? { income: 0, expense: 0 };
    const result = euroCents(income) - euroCents(expense);
    if (result !== row.resultCents || row.bookedChangeCents !== result + row.savingsAndInvestingCents
      + row.ownTransfersCents + row.paybackAdjustmentCents + row.receiptAndCashEntriesCents
      + row.coveredCashCents + row.paypalFoldingTimingCents) return { code: "reconciliationMismatch", monthKey: key };
  }
}
