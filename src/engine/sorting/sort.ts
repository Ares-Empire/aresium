import { cardMerchant, merchantKey, type SortingPayment } from "./merchant.js";
import { shopWords, withoutShopReferences } from "./shop-words.js";
import { shopIdentities } from "./shop-identity.js";
import { starterCategory } from "./starter-rules.js";
import { OWN_TRANSFERS, ownTransfers, type TransferPayment } from "./transfers.js";
import { findLocalPlace, resolveLocalPlaces, type LocalPlacesInput } from "./local-places.js";
import { DEFAULT_CATEGORIES, BUILT_IN_CATEGORIES } from "../categories.js";
import { tradeRepublicCardCategory, tradeRepublicCategory, tradeRepublicRow } from "./trade-republic.js";
import type { PhoneCoverage } from "../phone-ledger.js";
export type Learned = Readonly<Record<string, string>>;
export type SortResult = { categoryId: string | null; source: "structural" | "learned" | "starter" | null };

const defaultSpending = new Set(DEFAULT_CATEGORIES.filter((category) => category.kind === "spend").map((category) => category.id));
// A subset of the starter Salary rules with clear payroll meaning in the payment purpose.
const clearSalaryWords = new Set([
  "gehalt", "gehaltszahlung", "lohn", "lohnzahlung", "nettolohn", "nettogehalt",
  "lohnabrechnung", "gehaltsabrechnung", "entgeltabrechnung", "aushilfslohn",
  "ausbildungsverguetung", "verdienstabrechnung", "arbeitsentgelt",
]);
// Erstattung can be inside a compound such as Kostenerstattungsbetrag.
const reimbursementWord = /^(?:\p{L}*erstattung|auslagen|spesen|reisekosten|fahrtkosten|refund|reimbursement|expenses)/u;
function hasClearSalaryWord(payment: SortingPayment): boolean {
  return [payment.description, payment.bookingText]
    .some((text) => text && shopWords(withoutShopReferences(text)).some((word) => clearSalaryWords.has(word)));
}

function mentionsReimbursement(payment: SortingPayment): boolean {
  return [payment.counterparty, payment.description, payment.bookingText]
    .some((text) => text && shopWords(withoutShopReferences(text)).some((word) => reimbursementWord.test(word)));
}

// Learned choices can override bank interest and IBAN-only credits. Paired transfers and PayPal rules come first.
// Pass all of the person's payments: the transfer rules look across them.
export function sortPayments(payments: readonly TransferPayment[], options: {
  categories: readonly { id: string }[]; learned?: Learned; localPlaces?: LocalPlacesInput | boolean;
  phoneCoverage?: PhoneCoverage;
}): SortResult[] {
  const localPlaces = resolveLocalPlaces(options.localPlaces);
  const allowed = new Set(options.categories.map((c) => c.id));
  const allStarterCategories = [...DEFAULT_CATEGORIES, ...BUILT_IN_CATEGORIES, ...options.categories];
  const transfers = ownTransfers(payments, options.phoneCoverage);
  const provenTowns = new Set<string>();
  for (const payment of payments) for (const text of [payment.counterparty, payment.description, payment.bookingText]) {
    const card = text ? cardMerchant(text) : null;
    const words = card ? shopWords(card.town) : [];
    if (words.length === 1) provenTowns.add(words[0]);
  }
  const towns = [...provenTowns];
  const keys = options.learned ? payments.map(merchantKey) : [];
  const learned = options.learned ?? {};
  const learnedKeys = Object.keys(learned).sort();
  const distinct = [...new Set([...keys, ...learnedKeys])];
  const shops = shopIdentities(distinct);
  const identities = new Map(distinct.map((key, index) => [key, shops[index]]));
  const rememberedShops = new Map<string, string>();
  for (const key of learnedKeys) {
    const identity = identities.get(key)!;
    // No correction timestamps are available: the lexical first valid key breaks conflicts deterministically.
    if (identity && allowed.has(learned[key]) && !rememberedShops.has(identity)) rememberedShops.set(identity, learned[key]);
  }
  return payments.map((payment, index) => {
    const bankRow = tradeRepublicRow(payment.raw);
    const bankCategory = tradeRepublicCategory(bankRow);
    // A trade, fee or security payout can name a shop the person has learned.
    // The phone reserves the structural source for own transfers.
    if (bankCategory && bankRow?.type !== "INTEREST_PAYMENT") {
      return allowed.has(bankCategory) ? { categoryId: bankCategory, source: "starter" } : { categoryId: null, source: null };
    }
    const transfer = bankCategory ? null : transfers[index];
    if (transfer && transfer.rule !== "account-iban") return { categoryId: OWN_TRANSFERS, source: "structural" };
    if (bankCategory === null && !transfer) return { categoryId: null, source: null };
    const key = keys[index];
    // An exact rule, even for a removed category, blocks fallback to somebody else's choice at this shop.
    const remembered = !key ? null : Object.hasOwn(learned, key) ? learned[key]
      : rememberedShops.get(identities.get(key)!);
    const amount = payment.amount ?? 0;
    // Payments out to a name learned as Salary fall through to the built-in list and other fallbacks,
    // so salary paid back stays out of Salary.
    const outgoingSalary = remembered === "salary" && Number.isFinite(amount) && amount < 0;
    if (remembered && allowed.has(remembered) && !outgoingSalary) {
      // Only default spending categories have a known spending kind here. Custom categories keep their priority.
      // Check the full starter list so a recognized salary still surfaces when Salary is disabled.
      if (!bankCategory && Number.isFinite(amount) && amount > 0 && defaultSpending.has(remembered) && hasClearSalaryWord(payment)
        && starterCategory(payment, allStarterCategories, towns) === "salary" && !mentionsReimbursement(payment)) {
        return allowed.has("salary") ? { categoryId: "salary", source: "starter" } : { categoryId: null, source: null };
      }
      return { categoryId: remembered, source: "learned" };
    }
    if (transfer) return { categoryId: OWN_TRANSFERS, source: "structural" };
    // A match to a disabled category still blocks less specific rules.
    const cardCategory = tradeRepublicCardCategory(bankRow);
    const starterCategories = localPlaces || cardCategory ? allStarterCategories : options.categories;
    const proposed = bankCategory ?? starterCategory(payment, starterCategories, towns) ?? cardCategory
      ?? (localPlaces ? findLocalPlace(payment, localPlaces)?.categoryId : undefined);
    const categoryId = proposed && allowed.has(proposed) ? proposed : null;
    return { categoryId, source: categoryId ? "starter" : null };
  });
}
export function learn(learned: Learned, payment: SortingPayment, categoryId: string): Learned {
  const key = merchantKey(payment);
  return key ? { ...learned, [key]: categoryId } : { ...learned };
}
