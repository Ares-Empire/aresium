import { buildDashboard as buildEuroDashboard } from "../data/dashboard.js";
import type { Dashboard as EuroDashboard, DashboardSource as EuroSource, SourceTxn as EuroSourceTxn,
  Txn as EuroTxn } from "../data/dashboard.js";

interface CurrencyExclusion {
  /** Currency of the original amount, present when the payment counts on neither side after PayPal folding. */
  uncountedCurrency?: string;
}

export type SourceTxn = EuroSourceTxn & CurrencyExclusion;
export type Txn = EuroTxn & CurrencyExclusion;
export type DashboardSource = Omit<EuroSource, "transactions"> & { transactions: SourceTxn[] };
export type Dashboard = Omit<EuroDashboard, "transactions"> & { transactions: Txn[] };

export function buildDashboard(source: DashboardSource): Dashboard {
  if (!source.transactions.some((row) => row.uncountedCurrency !== undefined)) return buildEuroDashboard(source);
  // The shared accumulator lists zero rows in source order without putting them on either side.
  const dashboard = buildEuroDashboard({
    ...source,
    transactions: source.transactions.map((row) => row.uncountedCurrency === undefined ? row : { ...row, amount: 0 }),
  });
  return {
    ...dashboard,
    transactions: dashboard.transactions.map((row, i) => {
      const { amount, uncountedCurrency } = source.transactions[i];
      return uncountedCurrency === undefined ? row : { ...row, amount, uncountedCurrency };
    }),
  };
}
