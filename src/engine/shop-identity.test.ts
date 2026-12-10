import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CATEGORIES, learn, merchantKey, parsePaypalCsv, parseVrBankCsv, readBankText, shopIdentities, sortPayments,
  type TransferPayment } from "./index.js";
import { cardMerchant } from "./sorting/merchant.js";
import { legacyShopIdentities } from "./sorting/legacy-shop-identity.js";

const identities = (...names: string[]) => shopIdentities(names.map((counterparty) => merchantKey({ counterparty })));

test("shop identities remove legal suffixes without changing stored merchant keys", () => {
  const forms = ["GmbH", "AG", "SE", "KG", "OHG", "e.K.", "UAB", "ApS", "Ltd", "Pte. Ltd.", "Limited", "S.A.",
    "SAS", "SARL", "S.à r.l.", "B.V.", "N.V.", "S.L.", "S.r.l.", "S.p.A.", "Sp. z o.o.", "AB", "AS", "Oy", "Inc",
    "LLC", "Corp", "plc", "Pty", "oHG", "mbH", "UG (haftungsbeschränkt)", "e.V.", "gGmbH", "KGaA", "Aktiengesellschaft",
    "GmbH & Co. KG", "GmbH und Co. KG", "Pty Ltd"];
  for (const form of forms) {
    assert.deepEqual(shopIdentities([`Fiktivladen ${form}`, "Fiktivladen"]), ["fiktivladen", "fiktivladen"], form);
    assert.deepEqual(identities(`Fiktivladen ${form}`, "Fiktivladen"), ["fiktivladen", "fiktivladen"], form);
  }
  assert.equal(merchantKey({ counterparty: "Fiktivladen UAB" }), "fiktivladen uab");
  assert.equal(merchantKey({ counterparty: "Fiktivladen ApS" }), "fiktivladen aps");
  assert.deepEqual(identities("Too Good To Go ApS", "Too Good To Go"), ["too good to go", "too good to go"]);
  assert.deepEqual(shopIdentities(["AB Fiktivladen", "Fiktivladen Labs", "Fiktivladen Corporation"]),
    ["ab fiktivladen", "fiktivladen labs", "fiktivladen corporation"]);
});

test("comparison folds umlauts, accents, sharp s, punctuation and thanks", () => {
  assert.deepEqual(shopIdentities(["Fiktivläden-Café Straße sagt danke", "Fiktivlaeden Cafe Strasse dankt"]),
    ["fiktivlaeden cafe strasse", "fiktivlaeden cafe strasse"]);
  assert.deepEqual(shopIdentities(["Fiktivladen / Nord; Süd", "Fiktivladen Nord Sued"]),
    ["fiktivladen nord sued", "fiktivladen nord sued"]);
  assert.equal(shopIdentities(["Fiktiv's Laden"])[0], "fiktiv s laden");
  assert.deepEqual(shopIdentities(["", "", "   ", "***"]), ["", "", "", ""]);
  assert.deepEqual(shopIdentities([]), []);
});

test("known shops unify chain spellings, corporate changes and the Apple billing names", () => {
  for (const [names, identity] of [
    [["MGP Vinted - Kleiderkreisel", "Vinted, UAB", "Vinted", "Kleiderkreisel"], "vinted"],
    [["dm-drogerie markt", "dm drogerie", "dm drogerie markt", "DM DROGERIEMARKT", "dm"], "dm"],
    [["apple services", "apple.com bill", "apple store", "apple distribution international", "Apple", "apple music", "apple tv"], "apple"],
    [["REWE Markt Filiale 42 München", "REWE CITY", "REWE sagt danke", "Rewe-Eck"], "rewe"],
    [["PENNY 42 GARCHING", "Penny GmbH", "Penny LLC"], "penny"],
    [["Wolt Enterprises Deutschland", "Wolt"], "wolt"],
    [["BackWerk Filiale Beispielstadt", "Backwerk"], "backwerk"],
    [["Union Investment Service", "Union Investment"], "union investment"],
    [["Bauhaus E-Business Gesellschaft für Bau- und Hausbedarf mbH", "Bauhaus E-Business Gesellschaft", "Bauhaus E-Business"],
      "bauhaus e business gesellschaft"],
  ] as const) assert.deepEqual(identities(...names), names.map(() => identity), identity);
  // Identity ignores payment direction; sorting still uses the shop list's own direction rules.
  assert.deepEqual(sortPayments([{ counterparty: "Vinted, UAB", amount: 12 }], { categories: DEFAULT_CATEGORIES }),
    [{ categoryId: null, source: null }]);
});

test("shop boundaries and generic category words do not merge unrelated shops or people", () => {
  for (const [left, right] of [
    ["Apple", "Applebee's"], ["Apple", "Appleton Werkstatt"], ["REWE", "Reweck"],
    ["Penny", "Penny Lane 3"], ["Bauhaus", "Bauhaus Architektur"], ["Café Nord", "Café Süd"],
    ["Apotheke Ost", "Apotheke West"], ["Miete Nord", "Miete Süd"],
    ["Erika Mustermann", "Max Mustermann"], ["Max Mustermann", "Max Musterfrau"],
    ["dm", "Admiral"], ["Fiktivladen", "Fiktivladenhalle"],
  ]) {
    const result = identities(left, right);
    assert.notEqual(result[0], result[1], `${left} / ${right}`);
  }
  // Word rules can match inside a longer text, just as the category matcher does; whole merchants cannot.
  assert.equal(identities("MGP Vinted - Kleiderkreisel")[0], "vinted");
  assert.equal(identities("Fiktivbetrieb Penny")[0], "fiktivbetrieb penny");
  assert.deepEqual(identities("REWE Reisen", "REWE"), ["rewe reisen", "rewe"]);
});

test("cut-off names take the longest eligible completion at a word boundary or in its last word", () => {
  for (const [short, long, identity] of [
    ["autobahnen und schnellstrassen-fin", "autobahnen und schnellstraßen-finanzierungs", "autobahnen und schnellstrassen finanzierungs"],
    ["muenchener rueckver", "muenchener rueckversic", "muenchener rueckversic"],
    ["Fiktivfirma Nord", "Fiktivfirma Nord Niederlassung", "fiktivfirma nord niederlassung"],
  ]) assert.deepEqual(identities(short, long), [identity, identity], short);
  const ambiguous = ["Fiktivfirma Haupt", "Fiktivfirma Hauptlager", "Fiktivfirma Haupthaus"];
  assert.deepEqual(shopIdentities(ambiguous), ["fiktivfirma hauptlager", "fiktivfirma hauptlager", "fiktivfirma haupthaus"]);
  // Equal lengths choose the lexical first completion, without merging the completions with each other.
  assert.deepEqual(shopIdentities(["Fiktivfirma Lang", "Fiktivfirma Langz", "Fiktivfirma Langa"]),
    ["fiktivfirma langa", "fiktivfirma langz", "fiktivfirma langa"]);
});

test("prefixes require 12 characters and cannot stop inside an earlier word", () => {
  assert.deepEqual(shopIdentities(["Fiktivshop1", "Fiktivshop12"]), ["fiktivshop1", "fiktivshop12"]);
  assert.deepEqual(shopIdentities(["Fiktivladenx", "Fiktivladenxyz"]), ["fiktivladenxyz", "fiktivladenxyz"]);
  const texts = ["Fiktivfirma Niederl", "Fiktivfirma Niederlassung West"];
  assert.deepEqual(shopIdentities(texts), texts.map((text) => text.toLowerCase()));
  // Sharp-s folding is exact, not an edit-distance rule for a missing internal s.
  const different = identities("autobahnen und schnellstrasen-fin", "autobahnen und schnellstraßen-finanzierungs");
  assert.notEqual(different[0], different[1]);
});

test("two to four digit-free words join by permutation or by equal first and last names", () => {
  assert.deepEqual(identities("Erika Mustermann", "Mustermann, Erika"), ["erika mustermann", "erika mustermann"]);
  assert.deepEqual(identities("Max Mustermann", "Max Otto Mustermann", "Mustermann Max", "Max Otto Emil Mustermann"),
    Array(4).fill("max mustermann"));
  assert.deepEqual(identities("Max Otto Mustermann", "Max Emil Mustermann"), Array(2).fill("max emil mustermann"));
  assert.deepEqual(identities("Erika Otto Emil Mustermann", "Mustermann Emil Erika Otto"), Array(2).fill("erika otto emil mustermann"));
  // A known identity anchors an otherwise unrecognised ordering.
  assert.deepEqual(identities("Apple Store", "Store Apple"), ["apple", "apple"]);
  for (const names of [["Max Otto Emil Karl Mustermann", "Mustermann Karl Emil Otto Max"],
    ["Max2 Mustermann", "Mustermann Max2"], ["Max Mustermann2", "Max Otto Mustermann2"]]) {
    const result = identities(...names);
    assert.notEqual(result[0], result[1], names.join(" / "));
  }
});

test("identity results are deterministic, order-independent, duplicate-preserving and set-local", () => {
  const keys = ["", "Max Mustermann", "Mustermann Max", "Max Otto Mustermann", "dm drogerie", "Vinted UAB",
    "MGP Vinted - Kleiderkreisel", "Fiktivfirma Haupt", "Fiktivfirma Hauptlager", "Fiktivfirma Haupthaus",
    "muenchener rueckver", "muenchener rueckversic", "Apple Store", "Store Apple", ""];
  const expected = shopIdentities(keys);
  assert.deepEqual(shopIdentities([...keys].reverse()).reverse(), expected);
  for (let shift = 1; shift < keys.length; shift++) {
    const rotated = [...keys.slice(shift), ...keys.slice(0, shift)];
    assert.deepEqual(shopIdentities(rotated), [...expected.slice(shift), ...expected.slice(0, shift)]);
  }
  assert.deepEqual(shopIdentities([...keys, ...keys]), [...expected, ...expected]);
  assert.deepEqual(shopIdentities(["muenchener rueckver"]), ["muenchener rueckver"]);
  assert.deepEqual(keys.slice(0, 2), ["", "Max Mustermann"]); // input not mutated
  // Name permutations/middle words and directional prefixes can form a cycle. Resolve it stably, once.
  const cycle = ["Fiktivname Nord", "Fiktivname Mitte Nord", "Fiktivname Nordost Nord",
    "Fiktivname Nordost", "Fiktivname Mitte Nordost"];
  assert.deepEqual(shopIdentities(cycle), Array(5).fill("fiktivname nord"));
  assert.deepEqual(shopIdentities([...cycle].reverse()), Array(5).fill("fiktivname nord"));
});

const exchangeLine = (amount = "7,43", exchange = "1,086700 1,00% Auslandsums. 0,07", date = "09.10.2026") =>
  `OPENAI          USA SAN FRANCISCO            USD ${amount} Kurs: ${exchange}Umsatz vom ${date} MC Hauptkarte`;

test("foreign card exchange rates and fees never enter the merchant key", () => {
  for (const line of [exchangeLine(), exchangeLine("24,17", "1,129500 1,75% Auslandsums. 0,42", "21.10.2026"),
    exchangeLine("1.234,50", "1,125000 "), exchangeLine().replace("Kurs:", "Kurs"),
    "FIKTIVSHOP USA BEISPIELORT USD 7,43 Kurs: 1,086700 Umsatz vom 09.10.2026 Visa Debit",
    // Paid in euros abroad: only the foreign-use fee, no exchange rate.
    "FIKTIVSHOP PTE. LTD.        SGP BEISPIELORT          EUR 5,44 1,00% Auslandsums. 0,05Umsatz vom 02.06.2026 MC Hauptkarte"]) {
    // The merchant key keeps a foreign legal form (stored rules depend on it); the shop identity drops it.
    const expected = line.includes("PTE. LTD.") ? "fiktivshop pte. ltd" : line.startsWith("FIKTIVSHOP") ? "fiktivshop" : "openai";
    for (const field of ["counterparty", "description", "bookingText"]) assert.equal(merchantKey({ [field]: line }), expected, line);
    // cardMerchant gives the printed name; merchantKey then trims its trailing dot.
    assert.equal(cardMerchant(line)?.merchant.replace(/\.$/u, ""), expected);
    assert.equal(shopIdentities([expected])[0], expected.startsWith("fiktivshop") ? "fiktivshop" : "openai");
  }
  assert.equal(cardMerchant(exchangeLine())?.town, "san francisco");
  assert.equal(merchantKey({ counterparty: "Fiktivpartner", description: exchangeLine() }), "fiktivpartner");
  for (const bad of [exchangeLine().replace("Umsatz vom", "Rechnung vom"),
    exchangeLine().replace("09.10.2026", ""), exchangeLine().replace("USA SAN FRANCISCO", "US MUSTERSTADT"),
    "Fiktivshop Kurs: 1,086700 Umsatz vom 09.10.2026 MC Hauptkarte"]) assert.equal(cardMerchant(bad), null, bad);
});

test("foreign card texts survive both VR readers, with stable import ids", () => {
  const csv = ["IBAN Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Währung;Soll/Haben;Saldo nach Buchung",
    `;10.10.2026;10.10.2026;;Kreditkartenabrechnung;${exchangeLine()};6,84;EUR;S;123,45`].join("\n");
  const server = parseVrBankCsv(csv).transactions[0];
  const phone = readBankText(csv).transactions[0];
  assert.equal(merchantKey({ ...server, amount: Number(server.amount) }), "openai");
  assert.equal(merchantKey({ ...phone, amount: Number(phone.amount) }), "openai");
  assert.equal(phone.externalId, server.externalId);
  assert.equal(server.externalId, parseVrBankCsv(csv).transactions[0].externalId);
});

test("learning remains keyed by merchant, but follows shop identities across absent learned payees", () => {
  const learned = learn({}, { counterparty: "MGP Vinted - Kleiderkreisel" }, "custom");
  assert.deepEqual(learned, { "mgp vinted - kleiderkreisel": "custom" });
  const payments = [{ counterparty: "Vinted, UAB", amount: -12 }, { counterparty: "Kleiderkreisel", amount: -13 }];
  const options = { categories: [...DEFAULT_CATEGORIES, { id: "custom" }], learned };
  assert.deepEqual(sortPayments(payments, options), Array(2).fill({ categoryId: "custom", source: "learned" }));
  assert.deepEqual(sortPayments(payments, { ...options, categories: DEFAULT_CATEGORIES }),
    Array(2).fill({ categoryId: "clothes", source: "starter" }));
  for (const [from, to] of [["Max Mustermann", "Mustermann Max"], ["Max Mustermann", "Max Otto Mustermann"],
    ["muenchener rueckver", "muenchener rueckversic"], ["Fiktivshop GmbH", "Fiktivshop LLC"],
    ["Apple Services", "apple.com bill"], ["dm drogerie", "DM DROGERIEMARKT"]]) {
    assert.deepEqual(sortPayments([{ counterparty: to }], { categories: [{ id: "custom" }],
      learned: learn({}, { counterparty: from }, "custom") }), [{ categoryId: "custom", source: "learned" }], from);
  }
});

test("exact learning wins, removed exact categories block fallback, and conflicts have a stable winner", () => {
  const payments = ["Vinted UAB", "Kleiderkreisel", "MGP Vinted - Kleiderkreisel"].map((counterparty) => ({ counterparty }));
  const learned = { "vinted uab": "second", kleiderkreisel: "first" };
  const options = { categories: [{ id: "first" }, { id: "second" }], learned };
  const results = sortPayments(payments, options);
  assert.deepEqual(results.map((result) => result.categoryId), ["second", "first", "first"]);
  assert.deepEqual(sortPayments([...payments].reverse(), { ...options, learned: { kleiderkreisel: "first", "vinted uab": "second" } }).reverse(), results);
  assert.deepEqual(sortPayments(payments, { categories: [{ id: "first" }], learned }).map((result) => result.categoryId),
    [null, "first", "first"]);
  assert.deepEqual(sortPayments([{ counterparty: "PayPal" }, { counterparty: "" }],
    { categories: [{ id: "first" }], learned: { "": "first" } }), Array(2).fill({ categoryId: null, source: null }));
});

test("identity learning leaves structural matches and unrelated existing starter rules intact", () => {
  const payments = [{ source: "bank" as const, counterparty: "PayPal", amount: -12, date: "2026-03-03" },
    { source: "paypal" as const, counterparty: "Vinted UAB", amount: -12, date: "2026-03-02" },
    { counterparty: "REWE", amount: -20 }, { counterparty: "Max Mustermann", amount: -5 }];
  assert.deepEqual(sortPayments(payments, { categories: [...DEFAULT_CATEGORIES, { id: "custom" }],
    learned: { "mgp vinted - kleiderkreisel": "custom", paypal: "custom", "erika mustermann": "custom" } }), [
    { categoryId: "own-transfers", source: "structural" }, { categoryId: "custom", source: "learned" },
    { categoryId: "groceries", source: "starter" }, { categoryId: null, source: null },
  ]);
});

// Card descriptors print the shop's short name, an asterisk, then the product. Made-up shop names only.
const descriptorCases: [string, string[], string[]][] = [
  // 1. A descriptor joins its plain shop, with or without a space before the asterisk.
  ["descriptor and plain shop", ["fiktiva* cloud sub", "fiktiva"], ["fiktiva", "fiktiva"]],
  ["space before the asterisk", ["fiktiva *cloud sub", "fiktiva"], ["fiktiva", "fiktiva"]],
  ["no space at all", ["fiktiva*cloud sub", "fiktiva"], ["fiktiva", "fiktiva"]],
  // 2. Without a plain head key nothing changes.
  ["descriptor alone", ["fiktiva* cloud sub"], ["fiktiva cloud sub"]],
  ["unrelated keys", ["fiktiva* cloud sub", "fiktivb", "cloud sub", "fiktiv", "fiktivaa"],
    ["fiktiva cloud sub", "fiktivb", "cloud sub", "fiktiv", "fiktivaa"]],
  ["descriptors only", ["fiktiva* cloud sub", "fiktiva *storage"], ["fiktiva cloud sub", "fiktiva storage"]],
  ["head only as another descriptor", ["fiktiva* box", "fiktiva box* mini"], ["fiktiva box", "fiktiva box mini"]],
  // 3. Several descriptors with the same head.
  ["several descriptors", ["fiktiva* cloud sub", "fiktiva *storage", "fiktiva"], ["fiktiva", "fiktiva", "fiktiva"]],
  // 4. Payment processors are not shops.
  ["sumup", ["sumup *baeckerei fiktiv", "sumup"], ["sumup baeckerei fiktiv", "sumup"]],
  ["square", ["sq *cafe fiktiv", "sq"], ["sq cafe fiktiv", "sq"]],
  // 5. Known shops: Penny is a whole-name list entry, REWE a word the list finds inside longer names.
  ["head is a known shop", ["penny* fiktivprodukt", "penny"], ["penny", "penny"]],
  ["two different known shops", ["penny* rewe", "penny"], ["rewe", "penny"]],
  ["descriptor already a known shop", ["fiktiva* rewe", "fiktiva"], ["rewe", "fiktiva"]],
  // The second half of that guard: a word or prefix rule already tied the descriptor to a known shop.
  ["descriptor tied to a known shop by its first and last words", ["fiktiva", "fiktiva* cloud zeta", "fiktiva rewe zeta"],
    ["fiktiva", "rewe", "rewe"]],
  ["descriptor tied to a known shop by a prefix", ["fiktiva", "fiktiva* cloud", "fiktiva cloud rewe"],
    ["fiktiva", "rewe", "rewe"]],
  // The join runs last: no later rule carries the plain head anywhere through its descriptor.
  ["prefix keeps the plain head", ["fiktiva", "fiktiva* cloud sub", "fiktiva cloud subscriptions"],
    ["fiktiva", "fiktiva", "fiktiva cloud subscriptions"]],
  ["descriptors with crossed heads", ["fiktiva", "penny", "fiktiva* penny", "penny* fiktiva"],
    ["fiktiva", "penny", "fiktiva", "penny"]],
  // Several asterisks: the head ends at the first. With two supplied heads for one name the longest wins, so the
  // two plain shops stay apart.
  ["several asterisks", ["fiktiva* cloud* sub", "fiktiva"], ["fiktiva", "fiktiva"]],
  ["one name, two heads", ["fiktiva", "fiktiva zed", "fiktiva* zed foo", "fiktiva zed* foo"],
    ["fiktiva", "fiktiva zed", "fiktiva zed", "fiktiva zed"]],
  // Legal suffixes are cleaned off heads and plain shops alike.
  ["legal suffixes", ["fiktiva gmbh", "fiktiva gmbh* cloud sub", "fiktiva ltd* storage"], ["fiktiva", "fiktiva", "fiktiva"]],
  // A plain key spelled like a descriptor once cleaned is the same name: both stay together, and join the head
  // only when it is supplied (a known limit: "fiktiva zed" may be a shop of its own).
  ["plain and descriptor spelling, no head", ["fiktiva zed", "fiktiva* zed"], ["fiktiva zed", "fiktiva zed"]],
  ["plain and descriptor spelling", ["fiktiva", "fiktiva zed", "fiktiva* zed"], ["fiktiva", "fiktiva", "fiktiva"]],
  // A head that is itself a joined descriptor's name leads on to its own head.
  ["chain", ["fiktiva", "fiktiva* box", "fiktiva box", "fiktiva box* mini"], ["fiktiva", "fiktiva", "fiktiva", "fiktiva"]],
  ["chain without the middle plain key", ["fiktiva", "fiktiva* box", "fiktiva box* mini"],
    ["fiktiva", "fiktiva", "fiktiva box mini"]],
  // Platforms that sell other companies' products: their descriptors never join the platform's plain name.
  ["google play", ["google", "google *fiktivgame", "google*probewerk"], ["google", "google fiktivgame", "google probewerk"]],
  ["paddle", ["paddle.net", "paddle.net* fiktivapp", "paddle.net* probewerk"],
    ["paddle net", "paddle net fiktivapp", "paddle net probewerk"]],
  ["a platform name inside a longer head is a shop", ["fikt google", "fikt google* cloud"],
    ["fikt google", "fikt google"]],
];

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}
const byKey = (keys: readonly string[]) => {
  const identities = shopIdentities([...keys]);
  return Object.fromEntries(keys.map((key, index) => [key, identities[index]]));
};

test("a card descriptor joins its plain shop, never a processor or a different known shop", async (t) => {
  for (const [label, keys, expected] of descriptorCases) {
    await t.test(label, () => assert.deepEqual(shopIdentities(keys), expected));
  }
});

test("descriptor identities do not depend on the order of the keys", () => {
  for (const [label, keys, expected] of descriptorCases) {
    const wanted = Object.fromEntries(keys.map((key, index) => [key, expected[index]]));
    for (const order of permutations(keys)) assert.deepEqual(byKey(order), wanted, `${label}: ${order.join(" | ")}`);
  }
  // All cases in one set: rotations, the reverse and seeded shuffles give every key the same identity.
  const all = [...new Set(descriptorCases.flatMap(([, keys]) => keys))];
  const wanted = byKey(all);
  assert.equal(wanted["fiktiva* cloud sub"], "fiktiva");
  const orders = [[...all].reverse(), ...all.map((_, shift) => [...all.slice(shift), ...all.slice(0, shift)])];
  let seed = 430;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  for (let round = 0; round < 50; round++) {
    const order = [...all];
    for (let index = order.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [order[index], order[other]] = [order[other], order[index]];
    }
    orders.push(order);
  }
  for (const order of orders) assert.deepEqual(byKey(order), wanted, order.join(" | "));
});

test("descriptors of platforms that sell other companies' products never join the platform", () => {
  // Card statement spellings, sellers made up. Each platform's plain name is supplied too.
  const platforms: [plain: string, descriptors: string[]][] = [
    ["Google", ["GOOGLE *Fiktivgame", "GOOGLE*PROBEWERK"]],
    ["Google LLC", ["GOOGLE *Fiktivgame"]],
    ["Paddle.net", ["PADDLE.NET* FIKTIVAPP", "PADDLE.NET* PROBEWERK"]],
    ["Paddle.com", ["PADDLE.COM* FIKTIVAPP"]],
    ["FS", ["FS *FIKTIVSOFT", "FS* PROBEWERK"]],
    ["FSPRG", ["FSPRG*FIKTIVSOFT"]],
    ["FastSpring", ["FASTSPRING* FIKTIVSOFT"]],
    ["DRI", ["DRI*FIKTIVSOFT", "DRI*PROBEWERK"]],
    ["Digital River", ["DIGITAL RIVER*FIKTIVSOFT"]],
    ["2CO.COM", ["2CO.COM*FIKTIVSOFT", "2CO.COM*PROBEWERK"]],
    ["2Checkout.com", ["2CHECKOUT.COM*FIKTIVSOFT"]],
    ["Verifone", ["VERIFONE*FIKTIVSOFT"]],
    ["AMZN Mktp DE", ["AMZN Mktp DE*2X3Y45Z67", "AMZN Mktp DE*8K1L2M3N4"]],
    ["Amazon.de", ["AMAZON.DE*AB1CD2EF3", "AMAZON.DE*QR4ST5UV6"]],
    ["Amazon", ["AMAZON *FIKTIVSHOP"]],
    ["Microsoft", ["MICROSOFT*STORE", "MICROSOFT*FIKTIVGAME"]],
    ["MSFT", ["MSFT * FIKTIVAPP"]],
    ["Apple", ["APPLE* FIKTIVAPP"]],
    ["APL", ["APL*FIKTIVAPP"]],
    ["iTunes.com", ["ITUNES.COM*FIKTIVAPP"]],
    ["Xsolla", ["XSOLLA *FIKTIVGAME", "XSOLLA*PROBEWERK"]],
    ["eBay", ["EBAY O*FIKTIVORDER"]],
  ];
  for (const [plain, descriptors] of platforms) {
    const keys = [plain, ...descriptors].map((counterparty) => merchantKey({ counterparty }));
    assert.ok(keys.slice(1).every((key) => key.includes("*")), `${plain}: ${keys.join(" | ")}`);
    // The plain name pulls no descriptor: each keeps the identity it has without it, alone or with the others.
    assert.deepEqual(shopIdentities(keys).slice(1), shopIdentities(keys.slice(1)), plain);
    for (const [index, descriptor] of keys.slice(1).entries()) {
      assert.equal(shopIdentities([keys[0], descriptor])[1], shopIdentities([descriptor])[0], descriptors[index]);
    }
  }
});

test("a choice learned for one Google Play app does not sort another app's payments", () => {
  const categories = [...DEFAULT_CATEGORIES, { id: "games" }];
  const rows: TransferPayment[] = ["GOOGLE *Fiktivgame", "GOOGLE *Probewerk", "Google"].map((counterparty, index) => ({
    source: "bank", account: "bank", date: `2026-01-0${index + 1}`, amount: -4.99, currency: "EUR", counterparty,
    description: "", externalId: `google-${index}`, raw: {},
  }));
  const learned = learn({}, rows[0], "games");
  assert.deepEqual(sortPayments(rows, { categories, learned }).map((result) => result.source === "learned"),
    [true, false, false]);
});

// Main d7e8075 had no descriptor rule. Keys outside a descriptor join keep exactly main's identities.
type Entry = { key: string; text: string; head?: string; platform?: boolean };
const differentialEntries: Entry[] = [
  ...["fiktiva", "fiktiva zed", "zed fiktiva", "fiktiva cloud", "fiktiva cloud sub", "fiktiva cloud subscriptions",
    "fiktiva cloud rewe", "fiktiva rewe zeta", "fiktiva x zeta", "fiktiva box", "cloud sub", "fiktivb", "fiktivaa",
    "penny", "rewe", "fiktivabrand", "fiktivabrand cloud storage", "google", "sumup", "sq", "probewerk",
    "probewerk storage plus", "storage probewerk"].map((key) => ({ key, text: key })),
  { key: "paddle.net", text: "paddle net" }, { key: "fiktiva gmbh", text: "fiktiva" },
  { key: "fiktiva* cloud", text: "fiktiva cloud", head: "fiktiva" },
  { key: "fiktiva* cloud sub", text: "fiktiva cloud sub", head: "fiktiva" },
  { key: "fiktiva *storage", text: "fiktiva storage", head: "fiktiva" },
  { key: "fiktiva* cloud zeta", text: "fiktiva cloud zeta", head: "fiktiva" },
  { key: "fiktiva* zed foo", text: "fiktiva zed foo", head: "fiktiva" },
  { key: "fiktiva zed* foo", text: "fiktiva zed foo", head: "fiktiva zed" },
  { key: "fiktiva* zed", text: "fiktiva zed", head: "fiktiva" },
  { key: "fiktiva* rewe", text: "fiktiva rewe", head: "fiktiva" },
  { key: "fiktiva* box", text: "fiktiva box", head: "fiktiva" },
  { key: "fiktiva box* mini", text: "fiktiva box mini", head: "fiktiva box" },
  { key: "fiktivabrand* cloud", text: "fiktivabrand cloud", head: "fiktivabrand" },
  { key: "penny* fiktivprodukt", text: "penny fiktivprodukt", head: "penny" },
  { key: "penny* rewe", text: "penny rewe", head: "penny" },
  { key: "probewerk* storage", text: "probewerk storage", head: "probewerk" },
  { key: "google *fiktivgame", text: "google fiktivgame", head: "google", platform: true },
  { key: "google *probewerk", text: "google probewerk", head: "google", platform: true },
  { key: "paddle.net* fiktivapp", text: "paddle net fiktivapp", head: "paddle net", platform: true },
  { key: "sumup *fiktiva", text: "sumup fiktiva", head: "sumup", platform: true },
  { key: "sq *cloud sub", text: "sq cloud sub", head: "sq", platform: true },
];

test("keys outside a descriptor join keep main's identities, and a joined descriptor takes its head's", () => {
  let seed = 4302;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  let withoutPair = 0, withPair = 0;
  for (let round = 0; round < 1500; round++) {
    const size = 2 + Math.floor(random() * 8);
    const set = [...new Set(Array.from({ length: size },
      () => differentialEntries[Math.floor(random() * differentialEntries.length)]))];
    const keys = set.map((entry) => entry.key);
    const plain = new Set(set.filter((entry) => !entry.head).map((entry) => entry.text));
    // Names of descriptors whose plain head is supplied: only these may move, with keys spelled the same.
    const joinable = new Map<string, string[]>();
    for (const entry of set) {
      if (entry.head && !entry.platform && plain.has(entry.head)) {
        joinable.set(entry.text, [...joinable.get(entry.text) ?? [], entry.head]);
      }
    }
    if (joinable.size) withPair++; else withoutPair++;
    const before = legacyShopIdentities(keys), after = shopIdentities(keys);
    const byText = new Map(set.map((entry, index) => [entry.text, after[index]]));
    for (const [index, entry] of set.entries()) {
      const label = `${entry.key} in ${keys.join(" | ")}`;
      const heads = joinable.get(entry.text);
      if (!heads) assert.equal(after[index], before[index], label);
      else assert.ok(after[index] === before[index] || heads.some((head) => byText.get(head) === after[index]), label);
    }
    const reversed = shopIdentities([...keys].reverse()).reverse();
    assert.deepEqual(reversed, after, `order: ${keys.join(" | ")}`);
  }
  assert.ok(withoutPair > 300 && withPair > 300, `${withoutPair} sets without a pair, ${withPair} with`);
});

test("a PayPal export descriptor and the bank's PayPal line are one shop, and learned choices follow", async (t) => {
  const paypalCsv = ["Datum,Name,Typ,Währung,Brutto,Netto,Transaktionscode,Auswirkung auf Guthaben,Absender E-Mail-Adresse",
    `03.03.2026,FIKTIVA* CLOUD SUB,Allgemeine Zahlung,EUR,"-9,99","-9,99",FICTIONAL-SUB-1,Debit,`,
    `05.01.2026,FIKTIVA,Allgemeine Zahlung,EUR,"-4,99","-4,99",FICTIONAL-OLD-1,Debit,`].join("\n");
  const bankCsv = ["IBAN Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Währung;Soll/Haben;Saldo nach Buchung",
    ";04.03.2026;04.03.2026;PayPal Europe S.a.r.l. et Cie S.C.A;Basislastschrift;PP.4711.PP . Ihr Einkauf bei FIKTIVA. CLOUD SUB;9,99;EUR;S;123,45"].join("\n");
  const rows = (source: "bank" | "paypal", text: string): TransferPayment[] =>
    (source === "paypal" ? parsePaypalCsv(text) : parseVrBankCsv(text)).transactions.map((row) => ({
      source, account: source, date: row.bookingDate, amount: Number(row.amount), currency: row.currency,
      counterparty: row.counterparty, description: row.description, externalId: row.externalId, raw: row.raw,
    }));
  const [subscription, older] = rows("paypal", paypalCsv);
  const [bankLine] = rows("bank", bankCsv);
  // Merchant keys stay exactly as they are; only the identity joins them.
  const keys = [subscription, older, bankLine].map(merchantKey);
  assert.deepEqual(keys, ["fiktiva* cloud sub", "fiktiva", "fiktiva"]);
  await t.test("one identity", () => {
    assert.deepEqual(shopIdentities([keys[0], keys[2]]), ["fiktiva", "fiktiva"]);
    assert.deepEqual(shopIdentities(keys), ["fiktiva", "fiktiva", "fiktiva"]);
  });

  await t.test("learned choices follow", () => {
    const categories = [...DEFAULT_CATEGORIES, { id: "custom" }];
    const learned = learn({}, bankLine, "custom");
    assert.deepEqual(learned, { fiktiva: "custom" });
    // The bank's PayPal line is the top-up (an own transfer); the PayPal purchases take the learned choice.
    assert.deepEqual(sortPayments([bankLine, subscription, older], { categories, learned }), [
      { categoryId: "own-transfers", source: "structural" },
      { categoryId: "custom", source: "learned" }, { categoryId: "custom", source: "learned" },
    ]);
    // A learned key counts as supplied even without a plain payment, and the choice works the other way round.
    assert.deepEqual(sortPayments([subscription], { categories, learned }), [{ categoryId: "custom", source: "learned" }]);
    assert.deepEqual(sortPayments([older], { categories, learned: learn({}, subscription, "custom") }),
      [{ categoryId: "custom", source: "learned" }]);
  });
});
