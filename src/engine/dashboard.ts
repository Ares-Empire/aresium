import { buildDashboard as buildEuroDashboard } from "../data/dashboard.js";
import type { Dashboard as EuroDashboard, DashboardSource as EuroSource, SourceTxn as EuroSourceTxn,
  Txn as EuroTxn } from "../data/dashboard.js";

import { accountsError, reconciliationError, type AccountsProjection } from "./accounts.js";
import type { SuspendedPayback } from "./phone-ledger.js";

interface CurrencyExclusion {
  /** Currency of the original amount, present when the payment counts on neither side after PayPal folding. */
  uncountedCurrency?: string;
}

interface PhoneDashboard {
  categoryChangedPaymentIds?: string[];
  suspendedPaybacks?: SuspendedPayback[];
  accounts?: AccountsProjection;
}
interface PaypalMarker { paypalTopUp?: true }

export type SourceTxn = EuroSourceTxn & CurrencyExclusion & PaypalMarker;
export type Txn = EuroTxn & CurrencyExclusion & PaypalMarker;
export type DashboardSource = Omit<EuroSource, "transactions"> & PhoneDashboard & {
  transactions: SourceTxn[];
  barMonthKeys?: string[];
};
export type Dashboard = Omit<EuroDashboard, "transactions"> & PhoneDashboard & {
  transactions: Txn[];
  overview: EuroDashboard["overview"] & {
    /** Look up by key in byMonth. The overview arrays still follow the full months array. */
    barMonthKeys?: string[];
  };
};

export function buildDashboard(source: DashboardSource): Dashboard {
  const foreign = source.transactions.some((row) => row.uncountedCurrency !== undefined);
  // The shared accumulator lists zero rows in source order without putting foreign amounts on either side.
  const dashboard = buildEuroDashboard(foreign ? {
    ...source,
    transactions: source.transactions.map((row) => row.uncountedCurrency === undefined ? row : { ...row, amount: 0 }),
  } : source, source.accounts !== undefined);
  if (!foreign && !source.accounts) return dashboard;
  const error = source.accounts && reconciliationError(source.accounts, dashboard.byMonth);
  const accounts = source.accounts && error && !source.accounts.error
    ? accountsError(source.accounts.latest.asOf, error) : source.accounts;
  return {
    ...dashboard,
    transactions: dashboard.transactions.map((row, i) => {
      const { amount, uncountedCurrency, paypalTopUp } = source.transactions[i];
      return {
        ...row,
        ...(uncountedCurrency === undefined ? {} : { amount, uncountedCurrency }),
        ...(paypalTopUp ? { paypalTopUp } : {}),
      };
    }),
    ...(accounts ? {
      accounts, categoryChangedPaymentIds: source.categoryChangedPaymentIds,
      suspendedPaybacks: source.suspendedPaybacks,
      overview: { ...dashboard.overview, barMonthKeys: source.barMonthKeys },
    } : {}),
  };
}
