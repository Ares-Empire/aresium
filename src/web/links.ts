// Addresses the server's own pages link to (login-page.ts, contact-page.ts, legal-page.ts).
export const EMPIRE = "https://www.ares-empire.de";

export type PageLanguage = "en" | "de";

// aresium.de's own privacy policy and imprint, in both languages (legal-page.ts; owner, 2026-12-09: every website gets
// its own, so their contact links lead to Aresium's form and not the hub's). The demo's and the signed-in app's footer
// links them too (web/public/app/panels.jsx, LegalLinks).
export const LEGAL: Record<PageLanguage, { privacy: string; imprint: string }> = {
  en: { privacy: "/privacy", imprint: "/imprint" },
  de: { privacy: "/datenschutz", imprint: "/impressum" },
};

// Aresium's own contact form, one page per language (contact-page.ts).
export const CONTACT_PATHS: Record<PageLanguage, string> = { en: "/contact", de: "/kontakt" };

// The iPhone app's page in the App Store (the app's id in App Store Connect), live since the owner released 1.0 on
// 2026-12-09. The front page shows Apple's badge instead of the request button, and /app sends visitors to the store.
// null would bring back the TestFlight request form.
export const APP_STORE: string | null = "https://apps.apple.com/app/id6828556288";

// Until then visitors ask for a TestFlight invite: the contact form with "Get the app" chosen, in the browser's
// language (owner, 2026-10-30: each app gets its own form instead of the hub's).
export const REQUEST_APP: Record<PageLanguage, string> = {
  en: `${CONTACT_PATHS.en}?topic=access`, de: `${CONTACT_PATHS.de}?topic=access`,
};

// The one address everything links to for the app (owner, 2026-12-07): aresium.de/app, which the server sends on to
// APP_STORE once it is set and to REQUEST_APP before. Linked from the front page, the demo's band
// (web/public/app/data.js, GET_APP), the README, the owner's portfolio (ares content/apps.json, "request") and
// the hub's demo (ares-empire tools/empire_samples.py, ARESIUM_REQUEST), so a release changes only APP_STORE.
// Not to be mixed up with /app/, the folder of the demo's files.
export const GET_APP = "/app";
