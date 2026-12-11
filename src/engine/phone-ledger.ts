import type { PaymentLink } from "../data/dashboard.js";
import type { TransferPayment } from "./sorting/transfers.js";

export type ImportSpan = {
  accountId: string; source: "bank" | "paypal"; firstDay: string; lastDay: string; isIncluded: boolean;
};
export type PhoneCoverage = { today: string; importSpans: readonly ImportSpan[] };
export type TypedBalance = { day: string; cents: number; currency: "EUR" };
export type PhoneAccount = { id: string; typedBalance?: TypedBalance | null };
export type BalanceObservation = { accountId: string; paymentId: string; day: string; cents: number };
export type BalanceBreak = {
  accountId: string; firstDay: string; lastDay: string;
  reason: "leftOutBooking" | "deletedBooking" | "leftOutBalance" | "unreliableStatement";
};

export type PhoneLedger = {
  importSpans: readonly ImportSpan[];
  excludedPaymentIds: readonly string[];
  /** Stored evidence only. Links on omitted payers can be supplied here for suspension reporting. */
  transferContext: readonly (TransferPayment & { id: string; paysBack?: PaymentLink[] })[];
  accounts: readonly PhoneAccount[];
  balanceObservations?: readonly BalanceObservation[];
  balanceBreaks?: readonly BalanceBreak[];
};

export type SuspendedPayback = { from: string; to: string };

export const bookingDay = (row: { date: string }) => row.date.slice(0, 10);
export const euroCents = (amount: number) => Math.round(amount * 100);
