import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { LEGAL_CSP, LEGAL_PAGES, legalPage } from "./legal-page.js";
import { CONTACT_PATHS, LEGAL } from "./links.js";

const TEXTS = new URL("../../web/legal/", import.meta.url);
const PUBLIC = new URL("../../web/public/", import.meta.url);
const ownerDirectory = mkdtempSync(join(process.cwd(), ".test-owner-legal-"));
after(() => rmSync(ownerDirectory, { recursive: true, force: true }));
process.env.ARES_OWNER_FILE = join(ownerDirectory, "owner.json");
const owner = { name: "Alex Mustermann", street: "Example Street 1", city: "12345 Example City", email: "owner@example.org" };
writeFileSync(process.env.ARES_OWNER_FILE, JSON.stringify(owner));

const entries = [...LEGAL_PAGES.entries()];
const pages = new Map(await Promise.all(entries.map(async ([path, entry]) => [path, await legalPage(entry)] as const)));
const text = (file: string) => readFileSync(new URL(file, TEXTS), "utf8");

test("four pages: the privacy policy and imprint in English and German, at the paths every footer links", () => {
  assert.deepEqual(LEGAL, { en: { privacy: "/privacy", imprint: "/imprint" }, de: { privacy: "/datenschutz", imprint: "/impressum" } });
  assert.deepEqual(entries.map(([path, { name, language, file }]) => [path, name, language, file]), [
    ["/privacy", "privacy", "en", "privacy.html"],
    ["/imprint", "imprint", "en", "imprint.html"],
    ["/datenschutz", "privacy", "de", "datenschutz.html"],
    ["/impressum", "imprint", "de", "impressum.html"],
  ]);
  assert.deepEqual(readdirSync(TEXTS).sort(), ["datenschutz.html", "impressum.html", "imprint.html", "privacy.html"]);
});

test("each page names the owner from the owner file, links its pair, the other page and Aresium's own contact form", () => {
  for (const [path, { name, language, title }] of entries) {
    const page = pages.get(path) as string;
    const other = language === "en" ? "de" : "en";
    assert.match(page, new RegExp(`<html lang="${language}"`), path);
    assert.ok(page.includes(`<title>${title} · Aresium</title>`), path);
    assert.ok(page.includes(`<a class="lang" href="${LEGAL[other][name]}" hreflang="${other}" lang="${other}">`), path);
    assert.ok(page.includes(`<link rel="alternate" hreflang="${other}" href="${LEGAL[other][name]}" />`), path);
    assert.ok(page.includes(`<a href="${LEGAL[language][name]}" aria-current="page">`), path);
    const footer = page.match(/<footer class="legal">([\s\S]*?)<\/footer>/)?.[1] ?? "";
    const otherName = name === "privacy" ? "imprint" : "privacy";
    assert.ok(footer.includes(`<a href="${LEGAL[language][otherName]}">`), path);
    assert.ok(footer.includes(`<a href="${CONTACT_PATHS[language]}">${language === "en" ? "Contact" : "Kontakt"}</a>`), path);
    assert.ok(page.includes(`${owner.name}<br />${owner.street}<br />${owner.city}`), path);
    assert.ok(page.includes(`<a href="mailto:${owner.email}">${owner.email}</a>`), path);
    assert.doesNotMatch(page, /\{\{|\}\}/, path);   // every placeholder filled
    assert.doesNotMatch(page, /www\.ares-empire\.de\/(contact|kontakt)|href="https:\/\/www\.ares-empire\.de\/(imprint|impressum)/, path);
    assert.match(page, /<meta name="robots" content="noindex, follow" \/>/);
  }
  assert.ok(pages.get("/imprint")?.includes('Contact form: <a class="keep" href="/contact">aresium.de/contact</a>'));
  assert.ok(pages.get("/impressum")?.includes('Kontaktformular: <a class="keep" href="/kontakt">aresium.de/kontakt</a>'));
  assert.ok(pages.get("/privacy")?.includes('<a href="/contact">aresium.de/contact</a>'));
  assert.ok(pages.get("/datenschutz")?.includes('<a href="/kontakt">aresium.de/kontakt</a>'));
});

test("the pages load only this server's files, all of which exist and are public, and run no inline code", () => {
  assert.doesNotMatch(LEGAL_CSP, /unsafe|\*|connect-src/);
  for (const [path, page] of pages) {
    for (const [, url] of page.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
      assert.ok(url.startsWith("/") && !url.startsWith("//"), `${path}: ${url}`);
      if (url.startsWith("/datenschutz") || url.startsWith("/privacy") || url.startsWith("/imprint") || url.startsWith("/impressum")) continue;
      assert.ok(existsSync(new URL(url.slice(1), PUBLIC)), `${path}: ${url} missing in web/public`);
      assert.match(url, /^\/(app|fonts|forms|brand|site)\//, `${path}: ${url} is not in a public folder`);
    }
    assert.doesNotMatch(page, /<script>|<style|style="/, path);
  }
});

test("the texts hold no personal data, only the owner file's placeholders, and read as neutral legal documents", () => {
  for (const file of readdirSync(TEXTS)) {
    const body = text(file);
    // Any @ is the owner's email placeholder; no other address, name or number of the owner is written down.
    assert.doesNotMatch(body.replaceAll("{{OWNER_EMAIL}}", ""), /@/, file);
    assert.match(body, /\{\{OWNER_NAME\}\}<br \/>\{\{OWNER_STREET\}\}<br \/>\{\{OWNER_CITY\}\}/, file);
    for (const slot of body.match(/\{\{[^}]*\}\}/g) ?? [])
      assert.match(slot, /^\{\{OWNER_(NAME|STREET|CITY|EMAIL)\}\}$/, file);
    // Neutral statements, "Sie" or "you" only where the reader is addressed (as the hub's legal pages, owner 2026-10-25).
    const words = body.replace(/<[^>]+>/g, " ");
    if (file === "privacy.html" || file === "imprint.html")
      assert.deepEqual(words.match(/\bI\b|\b(?:me|my|mine|myself)\b/gi) ?? [], [], file);
    else
      assert.deepEqual(words.match(/\b(?:ich|mich|mir|mein\w*|du|dich|dir|dein\w*)\b/gi) ?? [], [], file);
  }
  // Both privacy policies have the same eleven sections, in the same order.
  const sections = (file: string) => [...text(file).matchAll(/<h2>(\d+)\./g)].map((match) => match[1]);
  assert.deepEqual(sections("privacy.html"), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
  assert.deepEqual(sections("datenschutz.html"), sections("privacy.html"));
  // The user account is the Empire's: its policy is linked in the page's language.
  assert.ok(text("privacy.html").includes('<a href="https://www.ares-empire.de/privacy">'));
  assert.ok(text("datenschutz.html").includes('<a href="https://www.ares-empire.de/datenschutz">'));
});

test("no page or script the website serves links the hub's privacy policy or imprint any more", () => {
  // aresium.de's footers and pages (src/web, web/public: the front page, login, contact, the demo and the signed-in
  // app) link its own, so their contact links lead to Aresium's form. Tests and third-party code aside.
  const hub = /https:\/\/www\.ares-empire\.de\/(?:privacy|imprint|datenschutz|impressum)\b/;
  for (const root of [new URL("./", import.meta.url), PUBLIC]) {
    for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.(ts|tsx|js|jsx|html)$/.test(name) || name.endsWith(".test.ts") || name.startsWith("vendor")) continue;
      assert.doesNotMatch(readFileSync(new URL(name, root), "utf8"), hub, name);
    }
  }
  const panels = readFileSync(new URL("app/panels.jsx", PUBLIC), "utf8");
  assert.match(panels, /german \? "\/datenschutz" : "\/privacy"/);
  assert.match(panels, /german \? "\/impressum" : "\/imprint"/);
});

test("the privacy policies say what happens, not more (review of 2026-12-09)", () => {
  // Each pair: a claim the first draft made that isn't true, and what is true instead (ares-empire docs/PRIVACY.md,
  // empire-ios docs/apps/Aresium.md and docs/APP-STORE.md).
  const checks: Record<string, { gone: RegExp[]; present: string[] }> = {
    "privacy.html": {
      gone: [/shared by the Ares apps/, /names or account numbers/, /stored in log files/, /Resend, Inc\./, /at most 6 months/],
      present: ["which no other app uses", "keeps no log of the requests", "cannot recognise a person's name",
        "discards the app's version and language", "sends it again", "a name is required",
        "QR code recognition", "notifications do not pass through any server", "up to a daily limit",
        "Resend (Plus Five Five, Inc.), USA"],
    },
    "datenschutz.html": {
      gone: [/gemeinsamen Speicherbereich/, /Namen oder Kontonummern/, /in Logdateien gespeichert/, /Resend, Inc\./, /höchstens 6 Monate/],
      present: ["den keine andere App nutzt", "führt kein Protokoll der von ihr beantworteten Anfragen",
        "können diese Prüfungen nicht", "verwirft Version und Sprache der App", "von selbst erneut",
        "ist ein Name erforderlich", "QR-Code-Erkennung", "laufen über keinen Server", "täglichen Höchstzahl",
        "Resend (Plus Five Five, Inc.), USA"],
    },
  };
  for (const [file, { gone, present }] of Object.entries(checks)) {
    const body = text(file).replace(/\s+/g, " ");
    for (const claim of gone) assert.doesNotMatch(body, claim, file);
    for (const fact of present) assert.ok(body.includes(fact), `${file}: ${fact}`);
  }
});

test("the privacy policies say what happens, not more (fix check of 2026-12-09)", () => {
  // The same in both languages. Sources: ares-empire accounts/pb_hooks/lib/support-sends.js (contact records go 12
  // months after `handled`) and docs/BACKUP.md (rotation); empire-auth.ts (60-second cache); empire-ios
  // MessagePlan.swift, Receipts.swift, WidgetSnapshot.swift, BankOutbox.swift; resend.com/security/gdpr (30 days).
  const checks: Record<string, { gone: RegExp[]; present: string[] }> = {
    "privacy.html": {
      gone: [/at the latest when these periods end/, /at most about/, /at most once a minute/, /It is not transmitted/,
        /latest month's spending/, /only the recognised text and the shop/, /tries again later/,
        /deleted 12 months after the enquiry has been closed/, /newest month in the imported transactions/,
        /the language or a display setting is chosen on aresium\.de/],
      present: ["stays on the account server until the controller marks the enquiry as dealt with",
        "deletes it automatically 12 months after that date", "mailbox is deleted by hand",
        "Resend keeps its own copy of each email it sends", "for 30 days", "sections 2 to 7",
        "The server keeps the 7 newest backups", "the newest of each of the 4 most recent weeks and of each of the 6 most recent months",
        "on the server after about 7 days, on the controller's computer after about 6 months",
        "whenever the last confirmation is more than a minute old",
        "Outside the dashboard behind the login, these choices stay in the browser",
        "such as the shop, date, time, amount, currency, payment method and category", "which ones were ruled out",
        "the date of the last import, overall and for each account, also while messages are switched off",
        "how many days ago the last import was", "neither amounts nor when the last import was",
        "the imported transactions together with cash entries and receipts added in the app", "including names given in the app",
        "the date of the newest of these entries",
        "or the language or a display setting in the demo or the dashboard",
        "On the contact and legal pages, the language follows the page's address and is not saved",
        "gives up after three tries in all", "A send that the account server refuses is not kept"],
    },
    "datenschutz.html": {
      gone: [/spätestens nach Ablauf dieser Fristen/, /höchstens etwa/, /höchstens einmal pro Minute/,
        /Sie wird nicht übertragen/, /Ausgaben des letzten Monats/, /nur der gelesene Text sowie/, /versucht es später/,
        /12 Monate nach Abschluss der Anfrage gelöscht/, /neuesten Monats in den importierten Buchungen/,
        /die Sprache oder eine Anzeige-Einstellung gewählt, wird/],
      present: ["bleibt auf dem Kontoserver, bis der Verantwortliche die Anfrage als erledigt markiert",
        "12 Monate nach diesem Datum löscht der Kontoserver sie automatisch", "von Hand gelöscht",
        "eine eigene Kopie jeder versendeten E-Mail", "30 Tage", "Abschnitten 2 bis 7",
        "Der Server behält die 7 neuesten Sicherungen", "die neueste aus jeder der letzten 4 Wochen und aus jedem der letzten 6 Monate",
        "auf dem Server nach etwa 7 Tagen, auf dem Rechner des Verantwortlichen nach etwa 6 Monaten",
        "sobald die letzte Bestätigung älter als eine Minute ist",
        "Außerhalb des Dashboards hinter der Anmeldung bleiben diese Einstellungen im Browser",
        "etwa Geschäft, Datum, Uhrzeit, Betrag, Währung, Zahlungsart und Kategorie", "welche Buchungen ausgeschlossen wurden",
        "das Datum des letzten Imports, insgesamt und je Konto, auch bei ausgeschalteten Mitteilungen",
        "wie viele Tage der letzte Import zurückliegt", "weder Beträge noch, wann der letzte Import war",
        "den importierten Buchungen zusammen mit in der App erfassten Barausgaben und Belegen", "auch selbst vergebenen Namen",
        "das Datum des neuesten dieser Einträge",
        "oder in der Demo oder im Dashboard die Sprache oder eine Anzeige-Einstellung",
        "Auf den Kontakt- und Rechtsseiten folgt die Sprache der Adresse der Seite und wird nicht gespeichert",
        "nach insgesamt drei Versuchen", "Was der Kontoserver zurückweist, wird nicht aufbewahrt"],
    },
  };
  for (const [file, { gone, present }] of Object.entries(checks)) {
    const body = text(file).replace(/\s+/g, " ");
    for (const claim of gone) assert.doesNotMatch(body, claim, file);
    for (const fact of present) assert.ok(body.includes(fact), `${file}: ${fact}`);
  }
});
