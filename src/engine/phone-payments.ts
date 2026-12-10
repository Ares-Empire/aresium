import { isPaypalBankFunding, foldPhonePaypal } from "./paypal.js";
import { bookingDay, type PhoneLedger } from "./phone-ledger.js";
import { isPaypalBankLine, OWN_TRANSFERS, ownTransfers, paypalTopUps, type TransferPayment } from "./sorting/transfers.js";
import { tradeRepublicCategory, tradeRepublicRow } from "./sorting/trade-republic.js";
import type { SourceCategory, SourcePayment } from "./source.js";

const protectedSources = new Set(["manual", "single", "receipt"]);

export function phonePayments(
  originals: readonly SourcePayment[], categories: readonly SourceCategory[], today: string, ledger: PhoneLedger,
) {
  const admitted = originals.filter((p) => bookingDay(p) <= today);
  const context = new Map<string, TransferPayment & { id: string }>(ledger.transferContext.map((p) => [p.id, p]));
  for (const p of originals) {
    const evidence = context.get(p.id);
    context.set(p.id, {
      ...evidence, id: p.id, account: p.accountId ?? evidence?.account, amount: p.amount, currency: p.currency,
      date: p.date, raw: p.raw ?? evidence?.raw, externalId: p.externalId, description: p.description,
      counterparty: p.counterparty,
    });
  }
  const evidence = [...context.values()];
  const coverage = { today, importSpans: ledger.importSpans };
  const topUps = new Set<string>();
  paypalTopUps(evidence, coverage).forEach((topUp, i) => { if (topUp) topUps.add(evidence[i].id); });
  const own = categories.find((c) => c.id === OWN_TRANSFERS && c.excludeFromTotals)?.name;
  const transfers = new Set(categories.filter((c) => c.excludeFromTotals).map((c) => c.name));
  const supportedTransfers = new Set<string>();
  if (own !== undefined && admitted.some((p) => p.category === own && p.categorySource === "structural"
    && p.amount < 0 && !topUps.has(p.id) && isPaypalBankLine(context.get(p.id)!))) {
    ownTransfers(evidence, coverage).forEach((rule, i) => { if (rule) supportedTransfers.add(evidence[i].id); });
  }
  const categoryChangedPaymentIds: string[] = [];
  const effective = admitted.map((p) => {
    const row = context.get(p.id)!;
    if (p.amount >= 0 || !isPaypalBankLine(row) || protectedSources.has(p.categorySource ?? "")) return p;
    const bankRow = tradeRepublicRow(row.raw);
    if (bankRow?.type !== "INTEREST_PAYMENT" && tradeRepublicCategory(bankRow)) return p;
    if (p.category !== own && p.category != null && transfers.has(p.category)) return p;
    let category = p.category;
    if (own !== undefined && topUps.has(p.id)) category = own;
    else if (p.category === own && p.categorySource === "structural" && !supportedTransfers.has(p.id)) category = null;
    if (category === p.category) return p;
    categoryChangedPaymentIds.push(p.id);
    return { ...p, category };
  });
  const effectiveTopUps = new Set(effective.filter((p) => p.category === own && topUps.has(p.id)).map((p) => p.id));
  const fundingIds = new Set(evidence.filter((p) => p.source !== "bank"
    && isPaypalBankFunding({ description: p.description ?? "", raw: p.raw })).map((p) => p.id));
  const funding = effective.filter((p) => fundingIds.has(p.id));
  const folded = foldPhonePaypal(
    effective.filter((p) => !fundingIds.has(p.id)),
    evidence.filter((p) => !fundingIds.has(p.id)),
    (id) => context.get(id)?.account ?? "",
  );
  return { admitted, funding, ...folded, categoryChangedPaymentIds, effectiveTopUps };
}
