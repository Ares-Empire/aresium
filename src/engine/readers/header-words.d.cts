export type Role = "date" | "valueDate" | "amount" | "debit" | "credit" | "balance" | "counterparty" | "text" | "kind"
  | "iban" | "accountIban" | "currency" | "reference" | "status";

export function headerKey(name: string): string;
export function wordScore(header: string, role: Role): number;
export function hasHeaderWords(header: string[], columns: {
  date: number;
  amount?: number;
  debit?: number;
  credit?: number;
}): boolean;
