// aresium.de's own privacy policy and imprint: /privacy and /imprint (English), /datenschutz and /impressum (German),
// open to everyone (owner, 2026-12-09: every website gets its own legal pages; aresium.de linked the hub's, whose
// contact links led to the Empire's form instead of Aresium's). The texts are web/legal/<file>.html, the body only, kept
// outside web/public so they are never served as they are. This file writes the frame around them in Aresium's look,
// the contact page's (contact-page.ts): the header with the other language, the footer with the other page and the
// contact form in the page's language, the name across the width at the end.
//
// The owner's name, address and email are not in the repo: {{OWNER_NAME}}, {{OWNER_STREET}}, {{OWNER_CITY}} and
// {{OWNER_EMAIL}} in the texts are filled from the owner file (owner.ts) on every request, so a changed address shows at
// once and nothing keeps a copy. Nothing comes from other hosts, and no inline script or style (LEGAL_CSP).
import { readFile } from "node:fs/promises";
import { esc } from "./html.js";
import { CONTACT_PATHS, LEGAL, type PageLanguage } from "./links.js";
import { loadOwner } from "./owner.js";

export const LEGAL_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
  "form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const TEXTS = new URL("../../web/legal/", import.meta.url);

type LegalName = "privacy" | "imprint";
export type LegalEntry = { name: LegalName; language: PageLanguage; file: string; title: string };

/** The page's path → which page, its language, its text file and its title. */
export const LEGAL_PAGES = new Map<string, LegalEntry>([
  [LEGAL.en.privacy, { name: "privacy", language: "en", file: "privacy.html", title: "Privacy policy" }],
  [LEGAL.en.imprint, { name: "imprint", language: "en", file: "imprint.html", title: "Imprint" }],
  [LEGAL.de.privacy, { name: "privacy", language: "de", file: "datenschutz.html", title: "Datenschutzerklärung" }],
  [LEGAL.de.imprint, { name: "imprint", language: "de", file: "impressum.html", title: "Impressum" }],
]);

const WORDS: Record<PageLanguage, { privacy: string; imprint: string; contact: string; otherLanguage: string }> = {
  en: { privacy: "Privacy", imprint: "Imprint", contact: "Contact", otherLanguage: "Deutsch" },
  de: { privacy: "Datenschutz", imprint: "Impressum", contact: "Kontakt", otherLanguage: "English" },
};

const OWNER_SLOT = /\{\{OWNER_(NAME|STREET|CITY|EMAIL)\}\}/g;

/** `text` with the owner's details in place of its placeholders, escaped; read from the owner file now, not cached. */
export function fillOwner(text: string): string {
  const owner = loadOwner();
  return text.replace(OWNER_SLOT, (_, key: string) => esc(owner[key.toLowerCase() as "name" | "street" | "city" | "email"]));
}

/** The page `entry` names, its text filled in. Throws when its text or the owner file can't be read. */
export async function legalPage(entry: LegalEntry): Promise<string> {
  const { name, language, title } = entry;
  const content = fillOwner(await readFile(new URL(entry.file, TEXTS), "utf8"));
  const w = WORDS[language];
  const other: PageLanguage = language === "en" ? "de" : "en";
  const otherPath = LEGAL[other][name];
  const link = (href: string, label: string, current: boolean) =>
    `<a href="${href}"${current ? ' aria-current="page"' : ""}>${esc(label)}</a>`;
  const footer = [
    link(LEGAL[language].privacy, w.privacy, name === "privacy"),
    link(LEGAL[language].imprint, w.imprint, name === "imprint"),
    link(CONTACT_PATHS[language], w.contact, false),
  ].join(" · ");
  const band = [..."ARESIUM"].map((letter) => `<span>${letter}</span>`).join("");

  return `<!doctype html>
<html lang="${language}" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<script src="/app/appearance.js"></script>
<title>${esc(title)} · Aresium</title>
<meta name="robots" content="noindex, follow" />
<link rel="icon" type="image/png" href="/brand/hermes.png" />
<link rel="apple-touch-icon" href="/brand/hermes.png" />
<link rel="alternate" hreflang="${other}" href="${otherPath}" />
<link rel="stylesheet" href="/fonts/fonts.css" />
<link rel="stylesheet" href="/forms/contact-form.css" />
<link rel="stylesheet" href="/forms/contact.css" />
<link rel="stylesheet" href="/site/legal.css" />
</head>
<body>
  <div class="page">
    <header class="top">
      <a class="home" href="/"><img src="/brand/hermes.png" alt="" width="34" height="34" /><span>Aresium</span></a>
      <a class="lang" href="${otherPath}" hreflang="${other}" lang="${other}">${esc(w.otherLanguage)}</a>
    </header>

    <main class="text">
${content}
    </main>

    <footer class="legal">
      ${footer}
    </footer>
  </div>
  <div class="band" aria-hidden="true">${band}</div>
</body>
</html>
`;
}
