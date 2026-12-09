// Addresses the server's own pages link to (login-page.ts, contact-page.ts).
export const EMPIRE = "https://www.ares-empire.de";

export type PageLanguage = "en" | "de";

// The privacy policy and imprint live on the hub, in both languages (ares-empire webauth/legal.py). ?app=aresium makes
// their contact links lead to Aresium's own form (CONTACT_PATHS) instead of the hub's (owner, 2026-12-09); the hub keeps
// it while the visitor moves between those pages. The demo's footer (web/public/app/panels.jsx, LegalLinks) passes it too.
const FROM_ARESIUM = "?app=aresium";
export const LEGAL: Record<PageLanguage, { privacy: string; imprint: string }> = {
  en: { privacy: `${EMPIRE}/privacy${FROM_ARESIUM}`, imprint: `${EMPIRE}/imprint${FROM_ARESIUM}` },
  de: { privacy: `${EMPIRE}/datenschutz${FROM_ARESIUM}`, imprint: `${EMPIRE}/impressum${FROM_ARESIUM}` },
};

// Aresium's own contact form, one page per language (contact-page.ts).
export const CONTACT_PATHS: Record<PageLanguage, string> = { en: "/contact", de: "/kontakt" };

// The iPhone app's page in the App Store. null until Apple's review is passed and the owner releases 1.0; on that day
// set it to "https://apps.apple.com/app/id6828556288" (the app's id in App Store Connect), and the front page shows
// Apple's badge instead of the request button while /app sends visitors to the store.
export const APP_STORE: string | null = null;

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
