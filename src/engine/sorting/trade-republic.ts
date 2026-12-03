import { TRADE_REPUBLIC_MATCH } from "../readers/bank-profiles.js";

type ExportRow = { category: string; type: string; asset_class: string; symbol: string; mcc_code?: string };
const requiredColumns = [...TRADE_REPUBLIC_MATCH, "asset_class", "symbol"];

export function tradeRepublicRow(raw: unknown): ExportRow | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const cells = raw as Record<string, unknown>;
  if (!requiredColumns.every((column) => Object.hasOwn(cells, column) && typeof cells[column] === "string")) return undefined;
  // A row with empty booking metadata can carry these columns as a template.
  if (!cells.category) return undefined;
  // The semicolon variant has the security columns but omits MCCs.
  if (Object.hasOwn(cells, "mcc_code") && typeof cells.mcc_code !== "string") return undefined;
  return cells as ExportRow;
}

// Spelling and category/type combinations from Portfolio Performance's TradeRepublicCSVExtractor,
// pinned in the Trade Republic reader profile.
const salesAndPurchases = new Set(["PRIVATE_MARKET_BUY", "PRIVATE_MARKET_SELL", "FINAL_MATURITY", "TILG"]);
const fees = new Set(["CARD_ORDERING_FEE", "FEE"]);
const income = new Set(["INTEREST_PAYMENT", "DIVIDEND", "DISTRIBUTION", "DIVIDEND_EQUIVALENT_PAYMENT"]);
const cards = new Set(["CARD_TRANSACTION", "CARD_TRANSACTION_INTERNATIONAL",
  "CARD_TRANSACTION_REFUND", "CARD_TRANSACTION_REFUND_REVERSAL"]);
const transfers = new Set([
  "CUSTOMER_INBOUND", "CUSTOMER_INPAYMENT", "CUSTOMER_INPAYMENT_REVERSAL", "CUSTOMER_OUTBOUND_REQUEST",
  "GENERAL_INBOUND", "MANUAL_CASH_TRANSFER", "TRANSFER_IN", "TRANSFER_OUT", "TRANSFER_INBOUND", "TRANSFER_OUTBOUND",
  "TRANSFER_INSTANT_INBOUND", "TRANSFER_INSTANT_OUTBOUND", "TRANSFER_DIRECT_DEBIT_INBOUND",
  "VIBAN_TRANSFER_INBOUND", "VIBAN_TRANSFER_OUTBOUND",
]);

/** Undefined allows the usual rules. Null suppresses merchant sorting for an unsupported security booking. */
export function tradeRepublicCategory(row: ExportRow | undefined): string | null | undefined {
  if (!row) return undefined;
  const { type } = row;
  if (row.category === "TRADING") return type === "BUY" || type === "SELL" ? "savings-investing" : null;
  if (row.category !== "CASH") return null;
  if (salesAndPurchases.has(type)) return "savings-investing";
  if (fees.has(type)) return "fees";
  if (income.has(type)) return "interest-dividends";
  if (cards.has(type) || transfers.has(type)) return undefined;
  return row.asset_class.trim() || row.symbol.trim() ? null : undefined;
}

// Visa Merchant Data Standards Manual, section 2. Use specific codes only. A named pharmacy can
// still sort to Health with the shop list because 5912 covers both drugstores and pharmacies.
const merchantCategories = new Map([
  ["4112", "bus-train"],     // Passenger rail
  ["4121", "taxi-sharing"],  // Taxis and ride-hailing
  ["4131", "bus-train"],     // Bus lines
  ["5045", "electronics"],  // Computers, peripherals and software
  ["5411", "groceries"],    // Supermarkets and grocery stores
  ["5541", "car-fuel"],     // Service stations
  ["5542", "car-fuel"],     // Automatic fuel dispensers
  ["5552", "car-fuel"],     // EV charging
  ["5732", "electronics"],  // Electronics stores
  ["5812", "eating-out"],   // Restaurants
  ["5813", "going-out"],    // Bars and nightclubs
  ["5912", "drugstore"],    // Drugstores and pharmacies
  ["8011", "health"],       // Doctors
  ["8021", "health"],       // Dentists and orthodontists
]);

export function tradeRepublicCardCategory(row: ExportRow | undefined): string | undefined {
  if (row?.category === "CASH" && cards.has(row.type) && Object.hasOwn(row, "mcc_code")) {
    return merchantCategories.get(row.mcc_code ?? "");
  }
}
