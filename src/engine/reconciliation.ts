import { resultSides, type Month } from "../data/dashboard.js";
import type { Reconciliation, TransferRow } from "./accounts.js";
import type { SourceTxn } from "./dashboard.js";
import { bookingDay, euroCents } from "./phone-ledger.js";
import { isEuro } from "../import/util.js";
import type { SourceCategory, SourcePayment } from "./source.js";

export function reconcileMonths(
  months: readonly Pick<Month, "key">[], bookings: readonly SourcePayment[], normalized: readonly SourcePayment[],
  transactions: readonly SourceTxn[], categories: readonly SourceCategory[],
  funding: readonly SourcePayment[], timing: readonly { row: SourcePayment; cents: number }[],
) {
  const transfersByMonth: Record<string, TransferRow[]> = {};
  const reconciliation = new Map<string, Reconciliation>();
  for (const month of months) {
    transfersByMonth[month.key] = [];
    reconciliation.set(month.key, {
      bookedChangeCents: 0, resultCents: 0, savingsAndInvestingCents: 0, ownTransfersCents: 0,
      paybackAdjustmentCents: 0, receiptAndCashEntriesCents: 0, coveredCashCents: 0, paypalFoldingTimingCents: 0,
      savingsAndInvestingOutCents: 0, savingsAndInvestingInCents: 0, ownTransfersOutCents: 0, ownTransfersInCents: 0,
      notCountedGrossCents: 0,
    });
  }
  const inMonth = (date: string) => reconciliation.get(date.slice(0, 7))!;
  for (const row of bookings) if (isEuro(row.currency)) inMonth(row.date).bookedChangeCents += euroCents(row.amount);
  for (const { row, cents } of timing) inMonth(row.date).paypalFoldingTimingCents += cents;

  const transferCategory = new Map(categories.filter((c) => c.excludeFromTotals).map((c) => [c.name,
    c.id === "savings-investing" ? "savingsAndInvesting" as const : "ownTransfers" as const]));
  const addTransfer = (row: SourcePayment, kind: TransferRow["kind"], transferOnly: boolean) => {
    const cents = euroCents(row.amount);
    const month = inMonth(row.date);
    const out = Math.max(0, -cents), incoming = Math.max(0, cents);
    if (kind === "savingsAndInvesting") {
      month.savingsAndInvestingCents += cents;
      month.savingsAndInvestingOutCents += out;
      month.savingsAndInvestingInCents += incoming;
    } else {
      month.ownTransfersCents += cents;
      month.ownTransfersOutCents += out;
      month.ownTransfersInCents += incoming;
      month.notCountedGrossCents += out + incoming;
    }
    transfersByMonth[row.date.slice(0, 7)].push({
      paymentId: row.id, accountId: row.accountId!, day: bookingDay(row), cents, kind, transferOnly,
    });
  };

  const storedById = new Map(normalized.map((p) => [p.id, p]));
  for (const row of transactions) {
    if (row.uncountedCurrency !== undefined) continue;
    const month = inMonth(row.date);
    const transfer = transferCategory.get(row.categoryName);
    const { spending, incoming } = resultSides(row, transfer !== undefined);
    const contribution = spending || incoming ? euroCents(row.counted ?? row.amount) : 0;
    month.resultCents += contribution;
    if (row.receiptId !== undefined) month.receiptAndCashEntriesCents -= contribution;
    else if (row.coveredBy !== undefined) month.coveredCashCents -= contribution;
    else if (transfer) addTransfer(storedById.get(row.id)!, transfer, false);
    else if (row.counted !== undefined) month.paybackAdjustmentCents += euroCents(row.amount) - contribution;
  }
  for (const row of funding) if (isEuro(row.currency)) addTransfer(row, "ownTransfers", true);
  for (const rows of Object.values(transfersByMonth)) rows.sort((a, b) => a.day.localeCompare(b.day));
  return { reconciliation, transfersByMonth };
}
