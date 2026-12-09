import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { LEGAL } from "./links.js";

// The hub's privacy policy and imprint link a contact form. Reached with ?app=aresium they link Aresium's own
// (aresium.de/contact, /kontakt) instead of the hub's (owner, 2026-12-09: "aresium.de uses the empire contact form
// wrongly"; ares-empire webauth/legal.py, APP_CONTACT).
const HUB_LEGAL = /https:\/\/www\.ares-empire\.de\/(?:privacy|imprint|datenschutz|impressum)\b[^"'`\s<)]*/g;

test("the links to the hub's privacy policy and imprint ask for Aresium's contact form, in both languages", () => {
  assert.deepEqual(LEGAL, {
    en: { privacy: "https://www.ares-empire.de/privacy?app=aresium", imprint: "https://www.ares-empire.de/imprint?app=aresium" },
    de: { privacy: "https://www.ares-empire.de/datenschutz?app=aresium", imprint: "https://www.ares-empire.de/impressum?app=aresium" },
  });
});

test("every page and script the website serves passes ?app=aresium when it links the hub's legal pages", () => {
  // The server's pages (src/web) and the website's files (web/public: the demo and the signed-in app, whose footer is
  // LegalLinks in app/panels.jsx), so a new link can't lead back to the hub's form. Tests and third-party code aside.
  const roots = [new URL("./", import.meta.url), new URL("../../web/public/", import.meta.url)];
  const found: string[] = [];
  for (const root of roots) {
    for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.(ts|tsx|js|jsx|html)$/.test(name) || name.endsWith(".test.ts") || name.startsWith("vendor")) continue;
      for (const link of readFileSync(new URL(name, root), "utf8").match(HUB_LEGAL) ?? []) {
        found.push(link);
        assert.match(link, /\?app=aresium$/, `${name}: ${link}`);
      }
    }
  }
  for (const link of ["https://www.ares-empire.de/privacy?app=aresium", "https://www.ares-empire.de/imprint?app=aresium"]) {
    assert.ok(found.includes(link), `the demo's footer (LegalLinks) is among them: ${link}`);
  }
});
