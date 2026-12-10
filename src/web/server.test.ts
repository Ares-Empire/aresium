import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { after, test } from "node:test";

process.env.EMPIRE_ALLOWED_USERS = "test-server-user";
process.env.APP_SERVER_MODE_USERS = "test-server-user";
const ownerDirectory = mkdtempSync(join(process.cwd(), ".test-owner-server-"));
after(() => rmSync(ownerDirectory, { recursive: true, force: true }));
process.env.ARES_OWNER_FILE = join(ownerDirectory, "owner.json");
const owner = {
  name: "Example Owner", street: "Example Street 1", city: "Example City", email: "owner@example.org",
};
writeFileSync(process.env.ARES_OWNER_FILE, JSON.stringify(owner));
const { handleRequest } = await import("./server.js");
const { APP_STORE } = await import("./links.js");
rmSync(process.env.ARES_OWNER_FILE);
const approved = { id: "test-server-user", approved: true, services: ["aresium"] };
const authResponse = (status: number, record: unknown = approved) => new Response(JSON.stringify({ record }), { status });
const NOINDEX_IN_HEAD = /<head>.*<meta name="robots" content="noindex, follow" \/>.*<\/head>/s;

// Exercise Node's real HTTP request/response streams and serialization entirely in memory.
// No listening sockets, external requests, imports or database access.
async function request(path: string, headers: IncomingHttpHeaders = {}, body?: Buffer[]) {
  const output: Buffer[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { output.push(Buffer.from(chunk)); callback(); },
  });
  const req = new IncomingMessage(socket as Socket);
  req.url = path;
  req.method = body ? "POST" : "GET";
  req.headers = { host: "test.invalid", ...headers };
  req.complete = true;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 0;
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const finished = once(res, "finish");
  const handled = handleRequest(req, res);
  for (const chunk of body ?? []) req.push(chunk);
  req.push(null);
  await handled;
  await finished;
  assert.equal(socket.destroyed, false, "the request must not destroy the connection");
  const raw = Buffer.concat(output).toString("utf8");
  const boundary = raw.indexOf("\r\n\r\n");
  assert.ok(boundary !== -1, "a complete HTTP response must reach the client");
  const responseHeaders: Record<string, string> = {};
  for (const line of raw.slice(0, boundary).split("\r\n").slice(1)) {
    const colon = line.indexOf(":");
    responseHeaders[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { status: res.statusCode, headers: responseHeaders, body: raw.slice(boundary + 4) };
}

test(
  "every API route shares the 401/403/503 JSON auth gate",
  async (t) => {
    const paths = [
      "/api/data",
      "/api/import",
      "/api/transaction/test",
      "/api/transaction/test/category",
      "/api/transaction/test/tags",
      "/api/unknown",
      "/api/fixed-costs",
      "/api/undo",
      "/api/paybacks/preview",
      "/api/paybacks",
      "/api/paybacks/link",
      "/api/paybacks/counting",
      "/api/names",
      "/api/names/display",
      "/api/selection",
      "/api/transactions",
      "/api/quick-sort",
      "/api/categories",
      "/api/cash"
    ];
    for (const [i, path] of paths.entries()) {
      for (const status of [401, 403, 503]) {
        const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(status));
        const result = await request(path, {
          authorization: `Bearer test-route-${i}-${status}`
        });
        assert.equal(result.status, status, path);
        assert.match(String(result.headers["content-type"]), /application\/json/);
        assert.equal(result.headers["cache-control"], "no-store");
        assert.equal(typeof JSON.parse(result.body).error, "string");
        assert.equal(result.headers["set-cookie"], undefined);
        fetch.mock.restore();
      }
      const missing = await request(path);
      assert.equal(missing.status, 401);
      assert.deepEqual(JSON.parse(missing.body), {
        error: "Please log in again."
      });
    }
  });

test("allowed bearer and session credentials pass the gate and refresh forwards Caddy's visitor IP", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>)["X-Forwarded-For"], "192.0.2.2");
    return authResponse(200);
  });
  for (const credential of [{ authorization: "Bearer test-server-bearer" }, { cookie: "aresium_session=test-server-cookie" }]) {
    const result = await request("/api/import", { ...credential, "x-forwarded-for": "192.0.2.1, 192.0.2.2" }, [Buffer.from("{}")]);
    assert.equal(result.status, 400); // passed auth; empty import rejected before any DB work
    assert.deepEqual(JSON.parse(result.body), { error: "Choose a .csv or .xml file to import." });
    assert.equal(result.headers["set-cookie"], undefined);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test(
  "unavailable sessions show a 503 page and recover on the next request",
  async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(503));
    for (const [i, path] of ["/", "/login", "/login/email", "/sso"].entries()) {
      const token = `test-page-unavailable-${i}`;
      const result = await request(
        path,
        {
          cookie: `aresium_session=${token}`
        },
        path === "/sso" ? [Buffer.from(`token=${token}`)] : undefined);
      assert.equal(result.status, 503);
      assert.match(result.body, /Login service unavailable, try again in a minute/);
      assert.match(result.body, NOINDEX_IN_HEAD);
      assert.doesNotMatch(result.body, /<form/);
      assert.equal(result.headers["set-cookie"], undefined);
    }
    fetch.mock.restore();
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const recovered = await request("/login", {
      cookie: "aresium_session=test-page-unavailable-0"
    });
    assert.equal(recovered.status, 303);
    assert.equal(recovered.headers.location, "/");
  });

test("denied website sessions still redirect to login and login forms stay reachable", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(403));
  const denied = await request("/", { cookie: "aresium_session=test-page-denied" });
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.location, "/login");
  const login = await request("/login/email", { cookie: "aresium_session=test-page-denied" });
  assert.equal(login.status, 200);
  assert.match(login.body, /<form/);
});

test("login POST also returns the 503 page during an outage or rate limit", async (t) => {
  for (const failure of [
    () => authResponse(429), () => authResponse(503),
    () => { throw new TypeError("Synthetic login connection failure"); },
  ]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => failure());
    const result = await request("/login", {}, [Buffer.from("email=sample%40example.invalid&password=test-password")]);
    assert.equal(result.status, 503);
    assert.match(result.body, /Login service unavailable, try again in a minute/);
    assert.match(result.body, NOINDEX_IN_HEAD);
    assert.doesNotMatch(result.body, /<form/);
    assert.equal(result.headers["set-cookie"], undefined);
    fetch.mock.restore();
  }
});

test(
  "successful login and SSO keep session cookie attributes and logout still clears it",
  async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async (url: unknown) => String(url).endsWith("auth-with-password")
        ? new Response(
          JSON.stringify({
            token: "test-login-cookie-token",
            record: approved
          }))
        : authResponse(200));
    for (const [path, form, token] of [
      ["/login", "email=sample%40example.invalid&password=test-password", "test-login-cookie-token"],
      ["/sso", "token=test-sso-cookie-token", "test-sso-cookie-token"],
    ]) {
      const result = await request(path, {}, [Buffer.from(form)]);
      assert.equal(result.status, 303);
      assert.equal(result.headers.location, "/");
      assert.equal(
        result.headers["set-cookie"],
        `aresium_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
    }
    const logout = await request("/logout");
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.location, "/login");
    assert.equal(
      logout.headers["set-cookie"],
      "aresium_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  });

test(
  "either credential can allow access; an unresolved credential preserves the session on outage",
  async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async (_url: unknown, init?: RequestInit) => {
        const token = (init?.headers as Record<string, string>).Authorization;
        return authResponse(token.endsWith("allowed") ? 200 : token.endsWith("unavailable") ? 503 : 403);
      });
    for (const [cookie, bearer, status] of [
      ["denied", "allowed", 400],
      ["allowed", "unavailable", 400],
      ["unavailable", "denied", 503],
      ["denied", "unavailable", 503],
    ] as const) {
      const result = await request(
        "/api/import",
        {
          cookie: `aresium_session=test-mixed-cookie-${cookie}`,
          authorization: `Bearer test-mixed-bearer-${bearer}`,
        },
        [Buffer.from("{}")]);
      assert.equal(result.status, status);
    }
  });

test("oversized import sends JSON 413 with the 25 MB limit, including multibyte bodies", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(200));
  const limit = 25 * 1024 * 1024;
  // Valid JSON of exactly the limit passes the size check, then fails import validation.
  const exact = Buffer.from(`"${"a".repeat(limit - 2)}"`);
  const atLimit = await request("/api/import", { authorization: "Bearer test-import-limit" }, [exact]);
  assert.equal(atLimit.status, 400);
  for (const content of [Buffer.alloc(limit + 1, "a"), Buffer.from("é".repeat(limit / 2 + 1))]) {
    const result = await request("/api/import", { authorization: "Bearer test-import-limit" }, [content, Buffer.from("discard the rest")]);
    assert.equal(result.status, 413);
    assert.match(String(result.headers["content-type"]), /application\/json/);
    assert.deepEqual(JSON.parse(result.body), { error: "Import exceeds the 25 MB request limit." });
  }
});

const { prisma } = await import("../lib/db.js");

// Prisma's proxy methods need assignment rather than mock.method (see queries.test.ts).
function replaceQuery<T extends object, K extends keyof T>(t: import("node:test").TestContext, target: T, key: K, implementation: unknown) {
  const original = target[key];
  target[key] = implementation as T[K];
  t.after(() => { target[key] = original; });
}
const jsonBody = (value: unknown) => [Buffer.from(JSON.stringify(value))];
const languageHeaders = (language: string) => ({ authorization: "Bearer test-language-approved", "accept-language": language });
function assertError(result: Awaited<ReturnType<typeof request>>, status: number, language: string, error: string) {
  assert.equal(result.status, status);
  assert.equal(result.headers["content-language"], language);
  assert.match(result.headers["content-type"], /application\/json/);
  assert.deepEqual(JSON.parse(result.body), { error });
}

test(
  "API auth errors follow the request language, including cached denials",
  async (t) => {
    for (const status of [401, 403, 503]) {
      const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(status));
      for (const language of ["en", "de", "en"] as const) {
        const result = await request(
          "/api/data",
          {
            authorization: `Bearer test-language-auth-${status}`,
            "accept-language": language,
          });
        const messages = {
          en: {
            401: "Please log in again.",
            403: "This account has no access to Aresium.",
            503: "Login service unavailable, try again in a minute."
          },
          de: {
            401: "Bitte melde dich erneut an.",
            403: "Dieses Konto hat keinen Zugang zu Aresium.",
            503: "Anmeldedienst nicht erreichbar, versuch es in einer Minute noch einmal."
          },
        };
        assertError(result, status, language, messages[language][status as 401 | 403 | 503]);
      }
      assert.equal(fetch.mock.callCount(), status === 503 ? 3 : 1);
      fetch.mock.restore();
    }
    assertError(
      await request("/api/data", {
        "accept-language": "de"
      }),
      401,
      "de",
      "Bitte melde dich erneut an.");
  });

test("API headers use the negotiated language and English fallback", async () => {
  for (const [header, language] of [
    [undefined, "en"], ["de", "de"], ["de-DE", "de"], ["de-DE,de;q=0.9,en;q=0.8", "de"],
    ["en", "en"], ["en-GB,de;q=0.5", "en"], ["fr", "en"], ["de;q=unreadable", "en"],
    ["en;q=0.5,de;q=0.8", "de"], ["en;q=0.8,de;q=0.8", "en"], ["de;q=0.8,en;q=0.8", "de"],
  ]) {
    assertError(await request("/api/pulse", { "accept-language": header }), 401, language!,
      language === "de" ? "Bitte melde dich erneut an." : "Please log in again.");
  }
});

test("import validation and request size errors are sentences in both languages", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(200));
  for (const language of ["en", "de"] as const) {
    for (const body of [{}, { files: [] }, { files: [{ name: "sample.txt", content: "sample" }] }]) {
      assertError(await request("/api/import", languageHeaders(language), jsonBody(body)), 400, language,
        language === "de" ? "Wähle eine .csv- oder .xml-Datei zum Importieren." : "Choose a .csv or .xml file to import.");
    }
    assertError(await request("/api/import", languageHeaders(language), [Buffer.alloc(25 * 1024 * 1024 + 1)]), 413, language,
      language === "de" ? "Der Import überschreitet die Grenze von 25 MB pro Anfrage." : "Import exceeds the 25 MB request limit.");
    assertError(await request("/api/transaction/sample/category", languageHeaders(language), [Buffer.alloc(1e6 + 1)]), 413, language,
      language === "de" ? "Diese Anfrage ist zu groß." : "This request is too large.");
  }
});

test(
  "each file's parser and database failures are translated without exposing raw errors",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    t.mock.method(console, "log", () => { });
    replaceQuery(t, prisma.categoryRule, "findMany", async () => []);
    replaceQuery(
      t,
      prisma.account,
      "upsert",
      async () => {
        throw new Error("Synthetic internal database error");
      });
    replaceQuery(t, prisma.transaction, "findMany", async () => []);
    const cases = [
      [
        "root.xml",
        "<Other/>",
        "This file is not a CAMT bank statement.",
        "Diese Datei ist kein CAMT-Kontoauszug."
      ],
      [
        "type.xml",
        "<Document><Other/></Document>",
        "Use a CAMT.052 or CAMT.053 bank statement.",
        "Verwende einen Kontoauszug im Format CAMT.052 oder CAMT.053."
      ],
      [
        "paypal.csv",
        "Transaction ID,Name\ntest-id,Sample",
        "Required columns are missing from the PayPal CSV file.",
        "In der PayPal-CSV-Datei fehlen erforderliche Spalten."
      ],
      [
        "bank.csv",
        "Unknown;Header\nSample;Value",
        "Required columns are missing from the VR Bank CSV file.",
        "In der VR-Bank-CSV-Datei fehlen erforderliche Spalten."
      ],
      [
        "broken.csv",
        'Transaction ID,Net\n"unclosed',
        "This file could not be read. Check the export and try again.",
        "Diese Datei konnte nicht gelesen werden. Prüfe den Export und versuch es noch einmal."
      ],
      [
        "database.csv",
        "Transaction ID,Net\n",
        "This file could not be imported. Try again in a minute.",
        "Diese Datei konnte nicht importiert werden. Versuch es in einer Minute noch einmal."
      ],
    ];
    for (const language of ["en", "de"] as const) {
      const result = await request(
        "/api/import",
        languageHeaders(language),
        jsonBody(
          {
            files: cases.map(([name, content]) => ({
              name,
              content
            }))
          }));
      assert.equal(result.status, 200);
      assert.equal(result.headers["content-language"], language);
      assert.deepEqual(
        JSON.parse(result.body).results,
        cases.map(
          ([name, _content, english, german]) => ({
            name,
            added: 0,
            total: 0,
            account: null,
            skipped: false,
            error: language === "de" ? german : english,
          })));
    }
  });

test(
  "a running import returns a translated 409 and releases the lock afterward",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    t.mock.method(console, "log", () => { });
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    replaceQuery(
      t,
      prisma.account,
      "upsert",
      async () => {
        started();
        await hold;
        return {
          id: "test-account"
        };
      });
    replaceQuery(t, prisma.transaction, "findMany", async () => []);
    replaceQuery(t, prisma.categoryRule, "findMany", async () => []);
    const first = request(
      "/api/import",
      languageHeaders("de"),
      jsonBody(
        {
          files: [{
            name: "sample.csv",
            content: "Transaction ID,Net\n"
          }]
        }));
    try {
      await entered;
      for (const language of ["en", "de"] as const) {
        assertError(
          await request("/api/import", languageHeaders(language), jsonBody({})),
          409,
          language,
          language === "de" ? "Ein Import läuft bereits." : "An import is already running.");
      }
    } finally {
      release();
    }
    const completed = await first;
    assert.equal(completed.status, 200);
    assert.equal(completed.headers["content-language"], "de");
    assert.deepEqual(
      JSON.parse(completed.body),
      {
        results: [
          {
            name: "sample.csv",
            added: 0,
            total: 0,
            account: "PayPal",
            skipped: false
          }
        ]
      });
    assert.equal((await request("/api/import", languageHeaders("en"), jsonBody({}))).status, 400);
  });

test(
  "transaction lookup, recategorise and tag errors follow the request language",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    let found = false;
    replaceQuery(t, prisma.transaction, "findUnique", async () => found ? {
      id: "sample"
    } : null);
    replaceQuery(t, prisma.category, "findFirst", async () => null);
    for (const language of ["en", "de"] as const) {
      found = false;
      for (const [path, body] of [
        ["/api/transaction/sample", undefined],
        ["/api/transaction/sample/category", {
          category: "Sample category"
        }],
        ["/api/transaction/sample/tags", {
          categories: []
        }],
      ] as const) {
        assertError(
          await request(path, languageHeaders(language), body ? jsonBody(body) : undefined),
          404,
          language,
          language === "de" ? "Buchung nicht gefunden." : "Transaction not found.");
      }
      found = true;
      for (const [suffix, body, english, german] of [
        [
          "category",
          {
            category: "Missing"
          },
          "Category not found.",
          "Kategorie nicht gefunden."
        ],
        [
          "tags",
          {
            categories: [],
            dropCurrent: true
          },
          "Choose at least one category.",
          "Wähle mindestens eine Kategorie."
        ],
        [
          "category",
          {},
          "Choose a transaction and a category.",
          "Wähle eine Buchung und eine Kategorie."
        ],
        [
          "tags",
          {},
          "Choose a transaction and its categories.",
          "Wähle eine Buchung und ihre Kategorien."
        ],
      ] as const) {
        assertError(
          await request(`/api/transaction/sample/${suffix}`, languageHeaders(language), jsonBody(body)),
          400,
          language,
          language === "de" ? german : english);
      }
    }
  });

test(
  "pulse follows the request language while dashboard and old stored detail stay identical",
  async (t) => {
    replaceQuery(
      t,
      prisma,
      "$transaction",
      async (fn: (db: typeof prisma) => Promise<unknown>) => fn(prisma));
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const now = new Date();
    const category = {
      name: "Sample category",
      color: "#123456",
      excludeFromTotals: false
    };
    const row = {
      id: "test-old-row",
      bookingDate: new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1, 12)),
      amount: -1339.32,
      category,
      tags: [],
      balance: 100,
      description: "Old English transaction text",
      account: {
        name: "Sample account"
      },
      raw: {
        Note: "Old English note"
      },
    };
    let rows = [row];
    replaceQuery(t, prisma.transaction, "findMany", async () => rows);
    replaceQuery(t, prisma.category, "findMany", async () => [category]);
    replaceQuery(t, prisma.transaction, "findUnique", async () => row);
    replaceQuery(t, prisma.webSettings, "findUnique", async () => null);
    const englishData = await request("/api/data", languageHeaders("en"));
    const germanData = await request("/api/data", languageHeaders("de"));
    assert.equal(germanData.status, 200);
    assert.equal(germanData.body, englishData.body);
    const englishDetail = await request("/api/transaction/test-old-row", languageHeaders("en"));
    const germanDetail = await request("/api/transaction/test-old-row", languageHeaders("de"));
    assert.equal(germanDetail.status, 200);
    assert.equal(germanDetail.body, englishDetail.body);
    assert.equal(JSON.parse(germanDetail.body).description, row.description);
    assert.equal(JSON.parse(germanDetail.body).account, "Sample account");
    for (const empty of [false, true]) {
      rows = empty ? [] : [row];
      for (const language of ["en", "de"] as const) {
        const result = await request("/api/pulse", languageHeaders(language));
        assert.equal(result.status, 200);
        assert.equal(result.headers["content-language"], language);
        assert.match(
          JSON.parse(result.body).line,
          empty
            ? (language === "de" ? /^Für .+ noch nichts importiert$/ : /^Nothing imported for .+ yet$/)
            : (language === "de" ? /^1\.339 € im .+ ausgegeben$/ : /^€1,339 spent in .+$/));
      }
    }
  });

test("unexpected API failures return a translated JSON sentence", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(200));
  replaceQuery(t, prisma.transaction, "findUnique", async () => { throw new Error("Synthetic database failure"); });
  for (const language of ["en", "de"] as const) {
    assertError(await request("/api/transaction/sample", languageHeaders(language)), 500, language,
      language === "de" ? "Etwas ist schiefgegangen. Versuch es in einer Minute noch einmal." : "Something went wrong. Try again in a minute.");
  }
});

test("the login form asks search engines to skip it, the front page may be found; both link Aresium's privacy policy and imprint", async () => {
  for (const path of ["/login", "/login/email"]) {
    const result = await request(path);
    assert.equal(result.status, 200);
    if (path === "/login")
      assert.doesNotMatch(result.body, /noindex/, path);
    else
      assert.match(result.body, NOINDEX_IN_HEAD, path);
    assert.ok(result.body.includes('<a href="/privacy">Privacy</a>'), path);
    assert.ok(result.body.includes('<a href="/imprint">Imprint</a>'), path);
  }
});

test("rejected login and SSO submissions return noindex pages", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: unknown) =>
    authResponse(String(url).endsWith("auth-with-password") ? 400 : 401));
  for (const [path, form] of [
    ["/login", "email=sample%40example.invalid&password=test-password"],
    ["/sso", "token=test-sso-rejected"],
  ]) {
    const result = await request(path, {}, [Buffer.from(form)]);
    assert.equal(result.status, 401, path);
    assert.match(result.body, NOINDEX_IN_HEAD, path);
  }
});

test("German browser headers keep login pages in English", async () => {
  const result = await request("/login/email", { "accept-language": "de" });
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-language"], "en");
  assert.match(result.body, /<form/);
  assert.ok(result.body.includes("Log in"));
});

test("the demo and the page's files are public; the dashboard and the API stay behind the login", async (t) => {
  // No credentials, and the account server is never asked.
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("the demo must not ask the account server"); });
  const demo = await request("/demo");
  assert.equal(demo.status, 200);
  assert.match(String(demo.headers["content-type"]), /text\/html/);
  assert.match(demo.body, /app\/data\.js/);
  assert.doesNotMatch(demo.body, /<meta\b[^>]*\bnoindex\b/i);
  const slash = await request("/demo/");
  assert.equal(slash.status, 303);
  assert.equal(slash.headers.location, "/demo");
  for (const path of ["/app/data.js", "/app/dashboard.sample.json", "/fonts/fonts.css", "/brand/hermes.png"]) {
    assert.equal((await request(path)).status, 200, path);
  }
  assert.equal(fetch.mock.callCount(), 0);
  fetch.mock.restore();
  // The real dashboard and its data still need a session.
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  for (const path of ["/", "/index.html"]) {
    const page = await request(path, { cookie: "aresium_session=test-demo-none" });
    assert.equal(page.status, 303, path);
    assert.equal(page.headers.location, "/login");
  }
  assert.equal((await request("/api/data", { cookie: "aresium_session=test-demo-none" })).status, 401);
});

test(
  "public files never reach outside web/public",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(401));
    for (const path of [
      "/app/../../.env",
      "/app/%2e%2e/%2e%2e/.env",
      "/brand/..%2f..%2fpackage.json",
      "/fonts/..%2f..%2f..%2f.env"
    ]) {
      const result = await request(path, {
        cookie: "aresium_session=test-traversal"
      });
      assert.ok([303, 403, 404].includes(result.status), `${path} answered ${result.status}`);
      assert.doesNotMatch(result.body, /DATABASE_URL|"name": "aresium"/);
    }
  });

test("the front page offers the app and the demo, not a login; the login form stays reachable", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const front = await request("/login", { cookie: "aresium_session=test-front" });
  assert.equal(front.status, 200);
  assert.match(front.body, /alt="Download on the App Store"/);
  assert.match(front.body, /href="\/demo"/);
  assert.doesNotMatch(front.body, /href="\/login\/email"|Sign up/);
  const form = await request("/login/email", { cookie: "aresium_session=test-front" });
  assert.equal(form.status, 200);
  assert.match(form.body, /<form/);
});

test("the contact form is open to everyone, in its language, with its own policy, and never asks the account server", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("the contact page must not ask the account server"); });
  for (const [path, language, title, imprintLink] of [
    ["/contact", "en", "Contact", '<a href="/imprint">imprint</a>'],
    ["/kontakt", "de", "Kontakt", '<a href="/impressum">Impressum</a>'],
  ] as const) {
    for (const headers of [{}, { cookie: "aresium_session=test-contact" }, { "accept-language": language === "en" ? "de" : "en" }]) {
      const page = await request(path, headers);
      assert.equal(page.status, 200, path);
      assert.match(String(page.headers["content-type"]), /text\/html/);
      assert.equal(page.headers["content-language"], language, path);
      assert.equal(page.headers["cache-control"], "no-cache");
      assert.match(String(page.headers["content-security-policy"]), /^default-src 'none';.*connect-src https:\/\/auth\.ares-empire\.de;/);
      assert.equal(page.headers["set-cookie"], undefined);
      assert.match(page.body, new RegExp(`<html lang="${language}" data-theme="dark">[\\s\\S]*<h1>${title}</h1>`));
      assert.match(page.body, NOINDEX_IN_HEAD, path);
      for (const value of [owner.email, ...owner.name.split(" ")]) {
        assert.ok(!page.body.toLowerCase().includes(value.toLowerCase()), path);
      }
      assert.ok(page.body.match(/data-problem="failed" hidden>(.*?)<\/p>/)?.[1].includes(imprintLink), path);
      assert.ok(page.body.match(/<noscript>(.*?)<\/noscript>/)?.[1].includes(imprintLink), path);
    }
  }
  for (const path of ["/forms/contact.css", "/forms/contact-form.css", "/forms/contact-form.js", "/fonts/fonts.css", "/fonts/SpaceGrotesk-Variable.ttf", "/brand/hermes.png"]) {
    assert.equal((await request(path)).status, 200, path);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("?topic=access opens the contact form on Get the app", async () => {
  const app = await request("/contact?topic=access");
  assert.match(app.body, /<option value="access" selected [^>]*>Get the app</);
  const german = await request("/kontakt?topic=access");
  assert.match(german.body, /<option value="access" selected [^>]*>App bekommen</);
  const other = await request("/contact?topic=%3Cscript%3E");
  assert.match(other.body, /<option value="question" selected/);
  assert.doesNotMatch(other.body, /%3Cscript|<script>/i);
});

test("aresium.de/app is the one address for the app: the App Store since the release on 2026-12-09", async (t) => {
  assert.equal(APP_STORE, "https://apps.apple.com/app/id6828556288");
  const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(401));
  for (const path of ["/app", "/app/"]) {
    const sent = await request(path);
    assert.equal(sent.status, 303);
    assert.equal(sent.headers.location, APP_STORE);
  }
  const german = await request("/app", { "accept-language": "de-DE,de;q=0.9,en;q=0.5" });
  assert.equal(german.headers.location, APP_STORE);
  assert.equal(fetch.mock.callCount(), 0, "the address needs no login");
  const front = await request("/login", { cookie: "aresium_session=test-get-app" });
  assert.match(front.body, /<a class="badge" href="https:\/\/apps\.apple\.com\/app\/id6828556288"><img src="\/site\/app-store-badge\.svg" alt="Download on the App Store"/);
  assert.doesNotMatch(front.body, /class="button"/, "the badge replaces the request button");
  assert.match(front.body, /<a href="\/demo">Try it in the browser<\/a>/);
  assert.doesNotMatch(front.body, /noindex/, "the app's page may be found");
  for (const shot of ["01-month", "02-import", "03-private", "04-shop", "05-fixed-costs", "06-paid-back"]) {
    assert.match(front.body, new RegExp(`<img src="/site/${shot}.jpg"`));
    const file = await request(`/site/${shot}.jpg`);
    assert.equal(file.status, 200);
    assert.equal(file.headers["content-type"], "image/jpeg");
  }
  const badge = await request("/site/app-store-badge.svg");
  assert.equal(badge.status, 200);
  assert.equal(badge.headers["content-type"], "image/svg+xml");
  // Apple's German badge, unaltered, for the demo's band in German; the front page is English and keeps the English one.
  assert.doesNotMatch(front.body, /app-store-badge-de\.svg/);
  const germanBadge = await request("/site/app-store-badge-de.svg");
  assert.equal(germanBadge.status, 200);
  assert.equal(germanBadge.headers["content-type"], "image/svg+xml");
  assert.match(germanBadge.body, /<title>Download_on_the_App_Store_Badge_DE_RGB_blk_092917<\/title>/);
  const demo = await request("/app/data.js");
  assert.match(demo.body, /const GET_APP = "\/app";/);
});

test("the front page shows one screenshot at a time, each in a phone frame with its caption, and loads nothing from elsewhere", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const { body } = await request("/login", { cookie: "aresium_session=test-front-shots" });
  const shots = ["01-month", "02-import", "03-private", "04-shop", "05-fixed-costs", "06-paid-back"];
  for (const [i, shot] of shots.entries()) {
    assert.match(body, new RegExp(`<figure class="slide" role="group" aria-roledescription="slide" aria-label="${i + 1} of 6">\\s*`
      + `<div class="phone"><img src="/site/${shot}.jpg" alt="[^"]{20,}"[^>]*></div>\\s*<figcaption>[^<]{10,}</figcaption>`));
  }
  assert.equal(body.match(/<figure class="slide"/g)?.length, shots.length);
  assert.equal(body.match(/<button type="button" aria-label="Screenshot \d of 6: [^"]+" aria-current="(true|false)"/g)?.length, shots.length);
  assert.match(body, /<button class="arrow prev" type="button" aria-label="Previous screenshot"/);
  assert.match(body, /<button class="arrow next" type="button" aria-label="Next screenshot"/);
  assert.match(body, /prefers-reduced-motion/, "motion follows the visitor's setting");
  assert.doesNotMatch(body, /Personal finance, understood/, "the owner took the tagline out (2026-12-09)");
  assert.doesNotMatch(body, /class="mark"|data:image\/png/, "the owner took the bust out (2026-12-09)");
  // Self-contained: the inline style and script, the files in /site/ and the two fonts in /fonts/, nothing from other hosts.
  assert.doesNotMatch(body, /<script[^>]*\bsrc=|@import/);
  for (const [, src] of body.matchAll(/\bsrc="([^"]*)"/g)) assert.match(src, /^\/site\//, src);
  const fonts = ["/fonts/Marcellus-Regular.ttf", "/fonts/SpaceGrotesk-Variable.ttf"];
  const links = [...body.matchAll(/<link\b[^>]*>/g)].map(([tag]) => tag);
  assert.deepEqual(links, [
    '<link rel="canonical" href="https://aresium.de/" />',
    '<link rel="icon" type="image/png" href="/brand/hermes.png" />',
    '<link rel="apple-touch-icon" href="/brand/hermes.png" />',
    ...fonts.map((font) => `<link rel="preload" href="${font}" as="font" type="font/ttf" crossorigin />`),
  ]);
  assert.equal((await request("/brand/hermes.png")).status, 200);
  assert.deepEqual([...body.matchAll(/url\(([^)]*)\)/g)].map(([, url]) => url), fonts.map((font) => `"${font}"`));
  for (const font of fonts) assert.equal((await request(font)).status, 200, font);
  // The owner's choice (2026-12-09): the name in Roman capitals, the text in Space Grotesk.
  assert.match(body, /h1 \{[^}]*font-family: "Marcellus"/);
  assert.match(body, /body \{[^}]*font-family: "Space Grotesk"/);
});

test("the contact form answers only GET and HEAD; anything else stays behind the login", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const posted = await request("/contact", { cookie: "aresium_session=test-contact-post" }, [Buffer.from("message=x")]);
  assert.equal(posted.status, 303);
  assert.equal(posted.headers.location, "/login");
  assert.equal((await request("/contact/", { cookie: "aresium_session=test-contact-slash" })).status, 303);
});

const phoneUser = { id: "test-phone-user", approved: true, services: ["aresium"] };

test("GET /api/mode answers server for APP_SERVER_MODE_USERS and phone for other accounts with the service", async (t) => {
  const logged = ["log", "info", "warn", "error"].map((name) => t.mock.method(console, name as "log", () => {}));
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const token = (init?.headers as Record<string, string>).Authorization;
    return authResponse(200, token.includes("phone") ? phoneUser : approved);
  });
  for (const [credential, mode] of [
    [{ authorization: "Bearer test-mode-owner" }, "server"],
    [{ authorization: "Bearer test-mode-phone" }, "phone"],
    [{ cookie: "aresium_session=test-mode-owner-cookie" }, "server"],
    // The app's Bearer token is the one that counts when both are sent.
    [{ cookie: "aresium_session=test-mode-owner-cookie", authorization: "Bearer test-mode-phone" }, "phone"],
  ] as const) {
    const result = await request("/api/mode", credential);
    assert.equal(result.status, 200);
    assert.match(String(result.headers["content-type"]), /application\/json/);
    assert.equal(result.headers["cache-control"], "no-store");
    assert.equal(result.headers["set-cookie"], undefined);
    assert.deepEqual(JSON.parse(result.body), { mode });
  }
  for (const method of logged) assert.equal(method.mock.callCount(), 0);
});

test("/api/mode is the only route open beyond the owner list: every other route still refuses a phone account", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(200, phoneUser));
  for (const path of ["/api/data", "/api/pulse", "/api/import", "/api/transaction/test", "/api/transaction/test/category", "/api/transaction/test/tags", "/api/unknown"]) {
    const result = await request(path, { authorization: "Bearer test-mode-phone-elsewhere" }, path === "/api/import" ? [Buffer.from("{}")] : undefined);
    assert.equal(result.status, 403, path);
  }
  const page = await request("/", { cookie: "aresium_session=test-mode-phone-page" });
  assert.equal(page.status, 303);
  assert.equal(page.headers.location, "/login");
  assert.deepEqual(JSON.parse((await request("/api/mode", { authorization: "Bearer test-mode-phone-elsewhere" })).body), { mode: "phone" });
});

test("/api/mode refusals carry the Empire's codes and follow the request language", async (t) => {
  const missing = await request("/api/mode", { "accept-language": "de" });
  assert.equal(missing.status, 401);
  assert.equal(missing.headers["content-language"], "de");
  assert.deepEqual(JSON.parse(missing.body), { error: "Bitte melde dich erneut an.", code: "unauthorized" });
  for (const [answer, status, code, english] of [
    [() => authResponse(401), 401, "unauthorized", "Please log in again."],
    [() => authResponse(200, { ...phoneUser, services: ["arestemis"] }), 403, "no_access", "This account has no access to Aresium."],
    [() => authResponse(200, { ...phoneUser, approved: false }), 403, "no_access", "This account has no access to Aresium."],
    [() => authResponse(403), 403, "no_access", "This account has no access to Aresium."],
    [() => authResponse(503), 503, "unavailable", "Login service unavailable, try again in a minute."],
  ] as const) {
    const fetch = t.mock.method(globalThis, "fetch", async () => answer());
    const result = await request("/api/mode", { authorization: "Bearer test-mode-refused", "accept-language": "en" });
    assert.equal(result.status, status);
    assert.equal(result.headers["content-language"], "en");
    assert.deepEqual(JSON.parse(result.body), { error: english, code });
    fetch.mock.restore();
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(200));
  assert.deepEqual(JSON.parse((await request("/api/mode", { authorization: "Basic test-mode-basic" })).body),
    { error: "Please log in again.", code: "unauthorized" });
  assert.equal(fetch.mock.callCount(), 0);
});

test(
  "fixed-cost and undo routes require the same login and translate malformed requests",
  async (t) => {
    for (const path of ["/api/fixed-costs", "/api/undo"]) {
      assert.equal((await request(path, {}, jsonBody({}))).status, 401);
      const denied = t.mock.method(globalThis, "fetch", async () => authResponse(403));
      assert.equal(
        (await request(path, {
          authorization: "Bearer test-fixed-denied"
        }, jsonBody({}))).status,
        403);
      denied.mock.restore();
    }
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    for (const language of ["en", "de"]) {
      const fixed = await request("/api/fixed-costs", languageHeaders(language), jsonBody({}));
      assert.equal(fixed.status, 400);
      assert.equal(fixed.headers["content-language"], language);
      assert.equal((await request("/api/undo", languageHeaders(language), jsonBody({}))).status, 409);
    }
  });

test(
  "fixed-cost exclusion persists, Count again restores it, undo is single-use and refuses an intervening import",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const category = {
      id: "fictional-housing",
      name: "Housing",
      icon: "House",
      color: "#123456",
      excludeFromTotals: false
    };
    let rows = [7, 8, 9, 10].map(
      (month, i) => ({
        id: "fictional-rent" + i,
        bookingDate: new Date(`2026-${String(month).padStart(2, "0")}-03T12:00Z`),
        createdAt: new Date(Date.UTC(2026, 0, i + 1)),
        amount: -800,
        currency: "EUR",
        categoryId: category.id,
        category,
        tags: [],
        balance: null,
        description: "Fictional rent",
        counterparty: "Fictional Housing",
        raw: {},
      }));
    let settings: unknown = null;
    const undos = new Map<string, unknown>();
    let counter = 0;
    replaceQuery(t, prisma.transaction, "findMany", async () => rows);
    replaceQuery(t, prisma.category, "findMany", async () => [category]);
    replaceQuery(t, prisma.categoryRule, "findMany", async () => []);
    replaceQuery(
      t,
      prisma.webSettings,
      "findUnique",
      async () => settings ? {
        data: settings
      } : null);
    replaceQuery(
      t,
      prisma.webSettings,
      "upsert",
      async (args: {
        update: {
          data: unknown
        }
      }) => {
        settings = structuredClone(args.update.data);
        return {};
      });
    replaceQuery(t, prisma.webUndo, "deleteMany", async () => ({}));
    replaceQuery(
      t,
      prisma.webUndo,
      "create",
      async ({ data }: {
        data: object
      }) => {
        const id = "undo" + ++counter;
        undos.set(id, {
          id,
          ...structuredClone(data)
        });
        return {
          id
        };
      });
    replaceQuery(
      t,
      prisma.webUndo,
      "findUnique",
      async ({ where }: {
        where: {
          id: string
        }
      }) => undos.get(where.id) || null);
    replaceQuery(
      t,
      prisma.webUndo,
      "delete",
      async ({ where }: {
        where: {
          id: string
        }
      }) => {
        undos.delete(where.id);
        return {};
      });
    replaceQuery(
      t,
      prisma,
      "$transaction",
      async (fn: (db: typeof prisma) => Promise<unknown>) => fn(prisma));
    const dashboard = () => request("/api/data", languageHeaders("en")).then((r) => JSON.parse(r.body));
    const post = (path: string, body: object) => request(path, languageHeaders("en"), jsonBody(body));
    const entry = (await dashboard()).fixedCosts.expenses.running[0];
    assert.equal(entry.amount, 800);
    const change = await post("/api/fixed-costs", {
      id: entry.id,
      ids: entry.ids,
      notFixed: true
    });
    assert.equal(change.status, 200);
    assert.equal((await dashboard()).fixedCosts.expenses.monthlyTotal, 0);
    assert.equal((await dashboard()).fixedCosts.expenses.takenOut[0].id, entry.id);
    const token = JSON.parse(change.body).undo;
    assert.equal((await post("/api/undo", {
      undo: token
    })).status, 200);
    assert.equal((await dashboard()).fixedCosts.expenses.monthlyTotal, 800);
    assert.equal((await post("/api/undo", {
      undo: token
    })).status, 409);
    const stale = JSON.parse(
      (await post(
        "/api/fixed-costs",
        {
          id: entry.id,
          ids: entry.ids,
          notFixed: true
        })).body).undo;
    rows = [
      ...rows,
      {
        ...rows[0],
        id: "fictional-new",
        bookingDate: new Date("2026-11-03T12:00Z"),
        createdAt: new Date("2026-11-04T12:00Z")
      }
    ];
    assert.equal((await post("/api/undo", {
      undo: stale
    })).status, 409);
    assert.equal(
      (await post(
        "/api/fixed-costs",
        {
          id: entry.id,
          ids: entry.ids,
          notFixed: false
        })).status,
      409);
    const live = (await dashboard()).fixedCosts.expenses.takenOut[0];
    assert.equal(live.id, entry.id);
    assert.equal(live.count, 5);
    assert.equal(
      (await post(
        "/api/fixed-costs",
        {
          id: live.id,
          ids: live.ids,
          notFixed: false
        })).status,
      200);
    assert.equal((await dashboard()).fixedCosts.expenses.monthlyTotal, 800);
  });

function fakeLedger(t: import("node:test").TestContext, rows: any[], categories: any[]) {
  const state = {
    rows,
    categories,
    settings: null as any,
    corrections: [] as any[],
    undos: new Map<string, any>(),
    counter: 0
  };
  replaceQuery(
    t,
    prisma.transaction,
    "findMany",
    async (args: any) => args?.where?.id?.in
      ? state.rows.filter((p: any) => args.where.id.in.includes(p.id))
      : state.rows);
  replaceQuery(
    t,
    prisma.transaction,
    "updateMany",
    async ({ where, data }: any) => {
      for (const p of state.rows.filter((p: any) => where.id.in.includes(p.id))) {
        Object.assign(p, data);
        p.category = state.categories.find((c: any) => c.id === data.categoryId) || null;
      }
      return {};
    });
  replaceQuery(
    t,
    prisma.categoryCorrection,
    "createMany",
    async ({ data }: any) => {
      state.corrections.push(...data);
      return {};
    });
  replaceQuery(
    t,
    prisma.transaction,
    "update",
    async ({ where, data }: any) => {
      const p = state.rows.find((p: any) => p.id === where.id);
      Object.assign(p, data);
      if ("categoryId" in data)
        p.category = state.categories.find((c: any) => c.id === data.categoryId) || null;
      return p;
    });
  replaceQuery(
    t,
    prisma.transactionTag,
    "deleteMany",
    async ({ where }: any) => {
      for (const p of state.rows)
        if (typeof where.transactionId === "string"
          ? p.id === where.transactionId
          : where.transactionId.in.includes(p.id))
          p.tags = where.categoryId ? p.tags.filter((tag: any) => tag.categoryId !== where.categoryId) : [];
      return {};
    });
  replaceQuery(
    t,
    prisma.transactionTag,
    "createMany",
    async ({ data }: any) => {
      for (const tag of data) {
        const p = state.rows.find((p: any) => p.id === tag.transactionId);
        p.tags.push(
          {
            ...tag,
            category: state.categories.find((c: any) => c.id === tag.categoryId)
          });
      }
      return {};
    });
  replaceQuery(
    t,
    prisma.category,
    "findMany",
    async (args: any) => args?.where?.removed === false
      ? state.categories.filter((c: any) => !c.removed)
      : state.categories);
  replaceQuery(
    t,
    prisma.category,
    "update",
    async ({ where, data }: any) => {
      const c = state.categories.find((c: any) => c.id === where.id);
      Object.assign(c, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
      return c;
    });
  replaceQuery(
    t,
    prisma.category,
    "create",
    async ({ data }: any) => {
      const c = {
        id: "fictional-category" + state.categories.length,
        icon: null,
        excludeFromTotals: false,
        side: null,
        otherSide: false,
        originalName: null,
        removed: false,
        ...data
      };
      state.categories.push(c);
      return c;
    });
  replaceQuery(
    t,
    prisma.category,
    "upsert",
    async ({ where, create, update }: any) => {
      let c = state.categories.find((c: any) => c.id === where.id);
      if (c)
        Object.assign(c, update); else {
        c = create;
        state.categories.push(c);
      }
      return c;
    });
  replaceQuery(
    t,
    prisma.category,
    "delete",
    async ({ where }: any) => {
      const i = state.categories.findIndex((c: any) => c.id === where.id);
      state.categories.splice(i, 1);
      return {};
    });
  replaceQuery(t, prisma.categoryRule, "findMany", async () => []);
  replaceQuery(
    t,
    prisma.webSettings,
    "findUnique",
    async () => state.settings ? {
      data: structuredClone(state.settings)
    } : null);
  replaceQuery(
    t,
    prisma.webSettings,
    "upsert",
    async (args: any) => {
      state.settings = structuredClone(args.update.data);
      return {};
    });
  replaceQuery(t, prisma.webUndo, "deleteMany", async () => ({}));
  replaceQuery(
    t,
    prisma.webUndo,
    "create",
    async ({ data }: any) => {
      const id = "fake-undo" + ++state.counter;
      state.undos.set(
        id,
        JSON.parse(
          JSON.stringify(
            {
              id,
              ...data
            },
            (_key, v) => v && typeof v === "object" && !Array.isArray(v)
              ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
              : v)));
      return {
        id
      };
    });
  replaceQuery(
    t,
    prisma.webUndo,
    "findUnique",
    async ({ where }: any) => state.undos.get(where.id) || null);
  replaceQuery(
    t,
    prisma.webUndo,
    "delete",
    async ({ where }: any) => {
      state.undos.delete(where.id);
      return {};
    });
  replaceQuery(
    t,
    prisma,
    "$transaction",
    async (fn: any) => {
      const before = structuredClone(
        {
          rows: state.rows,
          categories: state.categories,
          settings: state.settings
        });
      try {
        return await fn(prisma);
      } catch (error) {
        if (JSON.stringify(
          {
            rows: state.rows,
            categories: state.categories,
            settings: state.settings
          })
          !== JSON.stringify(before))
          Object.assign(state, before);
        throw error;
      }
    });
  return state;
}
const fictionalCategory = {
  id: "fake-food",
  name: "Fictional Food",
  color: "#123456",
  excludeFromTotals: false
};
const fictionalPayment = (id: string, date: string, amount: number, category = fictionalCategory) => ({
  id,
  externalId: "external-" + id,
  bookingDate: new Date(date + "T12:00Z"),
  createdAt: new Date(date + "T12:00Z"),
  amount,
  currency: "EUR",
  category,
  categoryId: category.id,
  tags: [],
  balance: null,
  description: "Fictional payment",
  counterparty: "Fictional " + id,
  raw: {}
});

test(
  "payback routes authenticate, preview oldest-first, save atomically, edit/remove and undo; stale previews refused",
  async (t) => {
    for (const path of ["/api/paybacks/preview", "/api/paybacks", "/api/paybacks/link"])
      assert.equal((await request(path, {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const state = fakeLedger(
      t,
      [
        fictionalPayment("e1", "2026-01-01", -90),
        fictionalPayment("e2", "2026-01-02", -60),
        fictionalPayment("p", "2026-02-01", 120)
      ],
      [fictionalCategory]);
    const post = (path: string, body: object) => request(path, languageHeaders("de"), jsonBody(body));
    const body = {
      ids: ["e2", "e1"],
      others: ["p"]
    };
    const preview = await post("/api/paybacks/preview", body);
    assert.equal(preview.status, 200);
    const plan = JSON.parse(preview.body);
    assert.deepEqual(plan.plan.links.map((l: any) => [l.to, l.amount]), [["e1", 90], ["e2", 30]]);
    const saved = await post("/api/paybacks", {
      ...body,
      revision: plan.revision
    });
    assert.equal(saved.status, 200);
    const dashboard = JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    assert.equal(dashboard.total.expense, 30);
    assert.equal(dashboard.total.income, 0);
    assert.equal(dashboard.byMonth["2026-01"].expense, 30);
    assert.equal(dashboard.byMonth["2026-02"].income, 0);
    assert.equal(
      (await post("/api/paybacks", {
        ...body,
        revision: plan.revision
      })).status,
      409);
    assert.equal(
      (await post("/api/paybacks/link", {
        from: "p",
        to: "e1",
        amount: 91
      })).status,
      400);
    assert.equal(
      (await post("/api/paybacks/link", {
        from: "p",
        to: "e1",
        amount: 0.001
      })).status,
      400);
    const edited = await post("/api/paybacks/link", {
      from: "p",
      to: "e1",
      amount: 45
    });
    assert.equal(edited.status, 200);
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(edited.body).undo
    })).status, 200);
    assert.equal(state.settings.links.p[0].amount + state.settings.links.p[1].amount, 120);
    const removed = await post("/api/paybacks/link", {
      from: "p",
      to: "e1",
      amount: 0
    });
    assert.equal(removed.status, 200);
    assert.equal(state.settings.links.p.length, 1);
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(removed.body).undo
    })).status, 200);
    assert.equal(state.settings.links.p.length, 2);
  });

test("the paybacks switch counts linked payments as booked, keeps the links and refuses anything but a yes or no", async (t) => {
  assert.equal((await request("/api/paybacks/counting", {}, jsonBody({ enabled: false }))).status, 401);
  t.mock.method(globalThis, "fetch", async () => authResponse(200));
  const state = fakeLedger(t, [
    fictionalPayment("meal", "2026-01-02", -1000),
    fictionalPayment("back", "2026-01-03", 1000),
  ], [fictionalCategory]);
  state.settings = { links: { back: [{ payment: "meal", amount: 1000 }] } };
  const post = (body: object) => request("/api/paybacks/counting", languageHeaders("en"), jsonBody(body));
  const data = async () => JSON.parse((await request("/api/data", languageHeaders("en"))).body);
  const subtracted = await data();
  assert.deepEqual([subtracted.total.expense, subtracted.total.income], [0, 0]);
  assert.equal(subtracted.subtractPaybacks, undefined);
  assert.equal((await post({ enabled: "no" })).status, 400);
  assert.equal((await post({ enabled: false })).status, 200);
  const booked = await data();
  assert.deepEqual([booked.total.expense, booked.total.income], [1000, 1000]);
  assert.equal(booked.subtractPaybacks, false);
  const meal = booked.transactions.find((p: { id: string }) => p.id === "meal");
  assert.equal(meal.counted, undefined);
  assert.deepEqual(meal.paidBackBy, [{ payment: "back", amount: 1000 }]);
  assert.equal((await post({ enabled: true })).status, 200);
  assert.deepEqual([(await data()).total.expense, (await data()).total.income], [0, 0]);
});

test(
  "remembered names persist for future imports, payment names win, display toggle and undo preserve bank ids",
  async (t) => {
    for (const path of ["/api/names", "/api/names/display"])
      assert.equal((await request(path, {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const state = fakeLedger(t, [fictionalPayment("one", "2026-01-01", -20)], [fictionalCategory]);
    const post = (path: string, body: object) => request(path, languageHeaders("en"), jsonBody(body));
    const data = async () => JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    assert.equal(
      (await post(
        "/api/names",
        {
          ids: ["one"],
          name: " Our Fictional Shop ",
          scope: "shop"
        })).status,
      200);
    const next = {
      ...fictionalPayment("two", "2026-02-01", -30),
      counterparty: "Fictional one"
    };
    state.rows.push(next);
    assert.equal((await data()).transactions[1].place, "Our Fictional Shop");
    const rename = await post("/api/names", {
      ids: ["one"],
      name: "Gift",
      scope: "payment"
    });
    assert.equal(rename.status, 200);
    assert.equal((await data()).transactions[0].place, "Gift");
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(rename.body).undo
    })).status, 200);
    assert.equal((await data()).transactions[0].place, "Our Fictional Shop");
    assert.equal((await post("/api/names/display", {
      enabled: false
    })).status, 200);
    assert.equal((await data()).transactions[0].place, "Fictional one");
    assert.equal(state.rows[0].externalId, "external-one");
    for (const language of ["en", "de"])
      assert.equal(
        (await request(
          "/api/names",
          languageHeaders(language),
          jsonBody({
            name: 3,
            ids: ["one"],
            scope: "shop"
          }))).status,
        400);
  });

test(
  "batch change previews shop peers once, keeps manual choices, learns "
  + "bank identities, and undo restores category/tags/links",
  async (t) => {
    for (const path of ["/api/selection", "/api/transactions"])
      assert.equal((await request(path, {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const target = {
      ...fictionalCategory,
      id: "fake-target",
      name: "Fictional Target"
    };
    const transfer = {
      ...fictionalCategory,
      id: "fake-transfer",
      name: "Transfer",
      excludeFromTotals: true
    };
    const rows = [
      fictionalPayment("a", "2026-01-01", -90),
      {
        ...fictionalPayment("peer", "2026-01-02", -60),
        counterparty: "Fictional a"
      },
      {
        ...fictionalPayment("manual", "2026-01-03", -30),
        counterparty: "Fictional a",
        categorySource: "manual"
      },
      fictionalPayment("in", "2026-01-04", 45)
    ];
    const state = fakeLedger(t, rows, [fictionalCategory, target, transfer]);
    state.settings = {
      links: {
        in: [{
          payment: "a",
          amount: 45
        }]
      }
    };
    const post = (path: string, body: object) => request(path, languageHeaders("en"), jsonBody(body));
    const preview = JSON.parse((await post("/api/selection", {
      ids: ["a"],
      category: target.name
    })).body);
    assert.equal(preview.total, 45);
    assert.equal(preview.otherCount, 1);
    assert.deepEqual(preview.otherIDs, ["peer"]);
    const switched = await post(
      "/api/transactions",
      {
        ids: ["a"],
        categories: [target.name],
        mode: "switch",
        otherPayments: true,
        revision: preview.revision
      });
    assert.equal(switched.status, 200);
    assert.equal(rows[0].categoryId, target.id);
    assert.equal(rows[1].categoryId, target.id);
    assert.equal(rows[2].categoryId, fictionalCategory.id);
    assert.equal(state.settings.learned["fictional a"].spend, target.id);
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(switched.body).undo
    })).status, 200);
    assert.equal(rows[0].categoryId, fictionalCategory.id);
    assert.equal(rows[1].categoryId, fictionalCategory.id);
    assert.equal(state.corrections.at(-1).toCategory, fictionalCategory.name);
    const added = await post(
      "/api/transactions",
      {
        ids: ["a", "peer"],
        categories: [target.name],
        mode: "add"
      });
    assert.equal(added.status, 200);
    assert.equal(rows[0].tags.length, 1);
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(added.body).undo
    })).status, 200);
    assert.equal(rows[0].tags.length, 0);
    const moved = await post(
      "/api/transactions",
      {
        ids: ["a"],
        categories: ["Transfer"],
        mode: "switch"
      });
    assert.equal(moved.status, 200);
    assert.equal(state.settings.links.in.length, 0);
    assert.equal((await post("/api/undo", {
      undo: JSON.parse(moved.body).undo
    })).status, 200);
    assert.equal(state.settings.links.in[0].payment, "a");
  });

test(
  "quick sort only changes the current unsorted name/direction, learns, skips sorted peers, and undo restores",
  async (t) => {
    assert.equal((await request("/api/quick-sort", {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const unsorted = (id: string, amount: number) => ({
      ...fictionalPayment(id, "2026-01-01", amount),
      counterparty: "Fictional Group",
      category: null,
      categoryId: null
    });
    const rows = [
      unsorted("a", -10),
      unsorted("b", -20),
      unsorted("in", 50),
      {
        ...fictionalPayment("sorted", "2026-01-01", -30),
        counterparty: "Fictional Group"
      }
    ];
    const state = fakeLedger(t, rows, [fictionalCategory]);
    const data = JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    const group = data.quickSort[0];
    assert.equal(group.count, 2);
    const body = {
      key: group.key,
      ids: group.ids,
      category: fictionalCategory.name
    };
    const saved = await request("/api/quick-sort", languageHeaders("en"), jsonBody(body));
    assert.equal(saved.status, 200);
    assert.equal(state.rows[0].categoryId, fictionalCategory.id);
    assert.equal(state.rows[2].categoryId, null);
    assert.equal(state.rows[3].categoryId, fictionalCategory.id);
    assert.equal((await request("/api/quick-sort", languageHeaders("en"), jsonBody(body))).status, 409);
    assert.equal(
      (await request(
        "/api/undo",
        languageHeaders("en"),
        jsonBody({
          undo: JSON.parse(saved.body).undo
        }))).status,
      200);
    assert.equal(state.rows[0].categoryId, null);
    assert.equal(Object.keys(state.settings.learned).length, 0);
  });

test(
  "category API requires login; creates or reuses both languages, pins "
  + "sides, renames, removes/restores defaults, and undoes",
  async (t) => {
    assert.equal((await request("/api/categories", {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const groceries = {
      ...fictionalCategory,
      id: "fictional-groceries",
      name: "Groceries",
      icon: "ShoppingCart",
      originalName: null as string | null,
      side: "spend",
      removed: false
    };
    const custom = {
      ...fictionalCategory,
      name: "Fictional Hobby",
      side: "spend",
      removed: false
    };
    const rows = [
      fictionalPayment("known", "2026-01-01", -20, custom),
      fictionalPayment("unknown", "2026-01-02", -30, custom)
    ];
    rows[0].counterparty = "REWE";
    const state = fakeLedger(t, rows, [custom, groceries]);
    const post = (body: object) => request("/api/categories", languageHeaders("de"), jsonBody(body));
    const data = async () => JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    for (const name of ["", " ", "Not sorted", "Nicht sortiert", "Cash", "Bargeld"])
      assert.equal(
        (await post({
          action: "create",
          name,
          side: "spend"
        })).status,
        400);
    const existing = await post({
      action: "create",
      name: "Lebensmittel",
      side: "income"
    });
    assert.equal(existing.status, 200);
    assert.equal(JSON.parse(existing.body).category.id, groceries.id);
    assert.equal((await data()).pick.income.includes("Groceries"), true);
    const created = await post({
      action: "create",
      name: "Fictional Garden",
      side: "income"
    });
    assert.equal(created.status, 200);
    const category = JSON.parse(created.body).category;
    assert.equal(category.side, "income");
    assert.ok(category.icon);
    assert.notEqual(category.icon, "Tag");
    const renamed = await post({
      action: "rename",
      id: groceries.id,
      name: "Fictional Pantry"
    });
    assert.equal(renamed.status, 200);
    assert.equal(groceries.originalName, "Groceries");
    assert.equal(
      (await post({
        action: "rename",
        id: groceries.id,
        original: true
      })).status,
      200);
    assert.equal(groceries.name, "Groceries");
    const deleted = await post({
      action: "delete",
      id: custom.id
    });
    assert.equal(deleted.status, 200);
    assert.equal(rows[0].categoryId, groceries.id);
    assert.equal(rows[1].categoryId, null);
    assert.equal(
      (await request(
        "/api/undo",
        languageHeaders("en"),
        jsonBody({
          undo: JSON.parse(deleted.body).undo
        }))).status,
      200);
    assert.equal(rows[0].categoryId, custom.id);
    assert.equal(rows[1].categoryId, custom.id);
    assert.ok(state.categories.some((c: any) => c.id === custom.id));
    const removed = await post({
      action: "delete",
      id: groceries.id
    });
    assert.equal(removed.status, 200);
    assert.equal(groceries.removed, true);
    assert.equal((await post({
      action: "restore",
      id: groceries.id
    })).status, 200);
    assert.equal(groceries.removed, false);
    assert.equal(
      (await post(
        {
          action: "side",
          id: category.id,
          side: "spend",
          otherSide: true
        })).status,
      200);
    assert.equal((await data()).pick.spend.includes(category.name), true);
  });

test(
  "manual cash validates login and cents, counts a gift and spending once, supports edit/delete/undo and name grouping",
  async (t) => {
    assert.equal((await request("/api/cash", {}, jsonBody({}))).status, 401);
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const state = fakeLedger(t, [fictionalPayment("bank", "2026-01-01", -10)], [fictionalCategory]);
    const post = (body: object) => request("/api/cash", languageHeaders("de"), jsonBody(body));
    const data = async () => JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    for (const patch of [
      {
        total: 0.001
      },
      {
        total: -1
      },
      {
        date: "2026-02-30"
      },
      {
        direction: "wrong"
      }
    ])
      assert.equal(
        (await post(
          {
            action: "create",
            shop: "Fictional Cash",
            date: "2026-01-02",
            total: 50,
            direction: "in",
            category: fictionalCategory.name,
            ...patch
          })).status,
        400);
    const gift = await post(
      {
        action: "create",
        shop: "Fictional Cash",
        date: "2026-01-02",
        total: 50,
        direction: "in",
        category: fictionalCategory.name
      });
    assert.equal(gift.status, 200);
    const source = state.settings.cashEntries[0].id;
    const spent = await post(
      {
        action: "create",
        shop: "Fictional Cash",
        date: "2026-01-03",
        total: 20,
        direction: "out",
        category: fictionalCategory.name,
        paidFrom: source
      });
    assert.equal(spent.status, 200);
    let d = await data();
    assert.equal(d.cash.months["2026-01"].received, 50);
    assert.equal(d.cash.months["2026-01"].spent, 20);
    assert.equal(d.total.expense, 30);
    assert.equal(d.total.income, 50);
    const entry = state.settings.cashEntries.find((p: any) => p.direction === "out");
    assert.equal(d.transactions.find((p: any) => p.id === entry.id).paybackEligible, false);
    assert.equal(Object.values(d.nameGroups).some((g: any) => g.rows.includes(entry.id)), true);
    const edit = await post({
      ...entry,
      action: "edit",
      total: 25
    });
    assert.equal(edit.status, 200);
    d = await data();
    assert.equal(d.total.expense, 35);
    assert.equal(
      (await request(
        "/api/undo",
        languageHeaders("en"),
        jsonBody({
          undo: JSON.parse(edit.body).undo
        }))).status,
      200);
    assert.equal((await data()).total.expense, 30);
    const deleted = await post({
      action: "delete",
      id: entry.id
    });
    assert.equal(deleted.status, 200);
    assert.equal((await data()).total.expense, 10);
    assert.equal(
      (await request(
        "/api/undo",
        languageHeaders("en"),
        jsonBody({
          undo: JSON.parse(deleted.body).undo
        }))).status,
      200);
    assert.equal((await data()).total.expense, 30);
  });

test(
  "new mutation routes refuse GET after authentication and expose no state",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    for (const path of [
      "/api/fixed-costs",
      "/api/undo",
      "/api/paybacks/preview",
      "/api/paybacks",
      "/api/paybacks/link",
      "/api/paybacks/counting",
      "/api/names",
      "/api/names/display",
      "/api/selection",
      "/api/transactions",
      "/api/quick-sort",
      "/api/categories",
      "/api/cash"
    ]) {
      const result = await request(path, languageHeaders("de"));
      assert.equal(result.status, 405);
      assert.equal(result.headers.allow, "POST");
      assert.equal(result.headers["content-language"], "de");
    }
  });

test(
  "shop renames, category switches and import rules see a descriptor's siblings through an old plain payment, "
  + "as the page does",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const target = {
      ...fictionalCategory,
      id: "fictional-tools",
      name: "Fictional Tools"
    };
    // Made-up shop: an old payment under its plain name, then two card descriptors of its products.
    const shopRows = () => [
      {
        ...fictionalPayment("plain", "2026-01-01", -4),
        counterparty: "FIKTIVA"
      },
      {
        ...fictionalPayment("cloud", "2026-02-01", -9),
        counterparty: "FIKTIVA* CLOUD"
      },
      {
        ...fictionalPayment("storage", "2026-03-01", -2),
        counterparty: "FIKTIVA* STORAGE"
      }
    ];
    const post = (path: string, body: object) => request(path, languageHeaders("en"), jsonBody(body));
    const data = async () => JSON.parse((await request("/api/data", languageHeaders("en"))).body);

    await t.test("a shop rename replaces a sibling's stored name", async (st) => {
      const state = fakeLedger(st, shopRows(), [fictionalCategory, target]);
      state.settings = {
        names: {
          "fiktiva* storage": "Old Alias"
        }
      };
      assert.deepEqual([...new Set((await data()).transactions.map((p: { nameKey: string }) => p.nameKey))],
        ["own:old alias"]);
      assert.equal((await post("/api/names", {
        ids: ["cloud"],
        name: "Fictional Cloud",
        scope: "shop"
      })).status, 200);
      assert.deepEqual({ ...state.settings.names }, {
        "fiktiva* cloud": "Fictional Cloud"
      });
      assert.deepEqual((await data()).transactions.map((p: { place: string }) => p.place),
        ["Fictional Cloud", "Fictional Cloud", "Fictional Cloud"]);
    });

    await t.test("a category switch updates a sibling's learned choice", async (st) => {
      const state = fakeLedger(st, shopRows(), [fictionalCategory, target]);
      state.settings = {
        learned: {
          "fiktiva* storage": {
            spend: fictionalCategory.id
          }
        }
      };
      assert.equal((await post("/api/transactions", {
        ids: ["cloud"],
        categories: [target.name],
        mode: "switch"
      })).status, 200);
      assert.deepEqual(JSON.parse(JSON.stringify(state.settings.learned)), {
        "fiktiva* storage": {
          spend: target.id
        },
        "fiktiva* cloud": {
          spend: target.id
        }
      });
    });

    await t.test("a new import takes a sibling's learned choice", async (st) => {
      const rows = shopRows().map((row) => ({
        ...row,
        categorySource: "rule"
      }));
      const state = fakeLedger(st, rows, [fictionalCategory, target]);
      state.settings = {
        learned: {
          "fiktiva* cloud": {
            spend: target.id
          }
        }
      };
      const { applyRememberedForImports } = await import("../data/web-ledger.js");
      await applyRememberedForImports(["storage"]);
      assert.deepEqual(rows.map((p) => p.categoryId), [fictionalCategory.id, fictionalCategory.id, target.id]);
    });
  });

test(
  "remembered category rules apply only to fresh eligible imports, "
  + "including shop aliases; manual choices and transfers stay",
  async (t) => {
    const target = {
      ...fictionalCategory,
      id: "fictional-tools",
      name: "Fictional Tools"
    };
    const transfer = {
      ...fictionalCategory,
      id: "fictional-transfer",
      name: "Transfer",
      excludeFromTotals: true
    };
    const rows = [
      {
        ...fictionalPayment("fresh", "2026-01-01", -20),
        counterparty: "Apple Services",
        categorySource: "rule"
      },
      {
        ...fictionalPayment("manual", "2026-01-01", -20),
        counterparty: "Apple Services",
        categorySource: "manual"
      },
      {
        ...fictionalPayment("transfer", "2026-01-01", -20, transfer),
        counterparty: "Apple Services",
        categorySource: "rule"
      },
      {
        ...fictionalPayment("existing", "2026-01-01", -20),
        counterparty: "Apple Services",
        categorySource: "rule"
      },
    ];
    fakeLedger(t, rows, [fictionalCategory, target, transfer]).settings = {
      learned: {
        "apple store": {
          spend: target.id
        }
      }
    };
    const { applyRememberedForImports } = await import("../data/web-ledger.js");
    await applyRememberedForImports(["fresh", "manual", "transfer"]);
    assert.equal(rows[0].categoryId, target.id);
    assert.equal(rows[0].categorySource, "rule");
    assert.equal(rows[0].externalId, "external-fresh");
    assert.equal(rows[1].categoryId, fictionalCategory.id);
    assert.equal(rows[2].categoryId, transfer.id);
    assert.equal(rows[3].categoryId, fictionalCategory.id);
  });

test(
  "Add can remove existing extra categories without moving the primary or changing headline money",
  async (t) => {
    t.mock.method(globalThis, "fetch", async () => authResponse(200));
    const extra = {
      ...fictionalCategory,
      id: "fictional-extra",
      name: "Fictional Extra"
    };
    const row = fictionalPayment("tagged", "2026-01-01", -20);
    const state = fakeLedger(t, [row], [fictionalCategory, extra]);
    state.rows[0].tags = [{
      transactionId: row.id,
      categoryId: extra.id,
      category: extra
    }];
    const result = await request(
      "/api/transactions",
      languageHeaders("en"),
      jsonBody(
        {
          ids: [row.id],
          mode: "add",
          categories: [],
          removeCategories: [extra.name]
        }));
    assert.equal(result.status, 200);
    assert.equal(row.categoryId, fictionalCategory.id);
    assert.equal(row.tags.length, 0);
    const data = JSON.parse((await request("/api/data", languageHeaders("en"))).body);
    assert.equal(data.total.expense, 20);
    assert.equal(
      (await request(
        "/api/undo",
        languageHeaders("en"),
        jsonBody({
          undo: JSON.parse(result.body).undo
        }))).status,
      200);
    assert.equal(row.tags.length, 1);
  });

test("aresium.de's own privacy policy and imprint are open to everyone, in their language, with the owner's details read on each request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("the legal pages must not ask the account server"); });
  const ownerFile = process.env.ARES_OWNER_FILE as string;
  t.after(() => rmSync(ownerFile, { force: true }));
  writeFileSync(ownerFile, JSON.stringify(owner));
  for (const [path, language, title, contact, other] of [
    ["/privacy", "en", "Privacy policy", '<a href="/contact">Contact</a>', "/datenschutz"],
    ["/imprint", "en", "Imprint", '<a href="/contact">Contact</a>', "/impressum"],
    ["/datenschutz", "de", "Datenschutzerklärung", '<a href="/kontakt">Kontakt</a>', "/privacy"],
    ["/impressum", "de", "Impressum", '<a href="/kontakt">Kontakt</a>', "/imprint"],
  ] as const) {
    for (const headers of [{}, { cookie: "aresium_session=test-legal" }, { "accept-language": language === "en" ? "de" : "en" }]) {
      const page = await request(path, headers);
      assert.equal(page.status, 200, path);
      assert.match(String(page.headers["content-type"]), /text\/html/);
      assert.equal(page.headers["content-language"], language, path);
      assert.equal(page.headers["cache-control"], "no-store");
      assert.match(String(page.headers["content-security-policy"]), /^default-src 'none';/);
      assert.equal(page.headers["set-cookie"], undefined);
      assert.match(page.body, new RegExp(`<html lang="${language}" data-theme="dark">[\\s\\S]*<title>${title} · Aresium</title>[\\s\\S]*<h1>${title}</h1>`));
      assert.match(page.body, NOINDEX_IN_HEAD, path);
      for (const value of [owner.name, owner.street, owner.city, `mailto:${owner.email}`])
        assert.ok(page.body.includes(value), `${path}: ${value}`);
      assert.match(page.body, new RegExp(`<footer class="legal">[\\s\\S]*${contact}[\\s\\S]*</footer>`));
      assert.match(page.body, new RegExp(`<a class="lang" href="${other}"`));
      assert.doesNotMatch(page.body, /\{\{|www\.ares-empire\.de\/(contact|kontakt)/);
    }
  }
  // The file is read for every request, so a changed address shows at once; the details are escaped.
  writeFileSync(ownerFile, JSON.stringify({ ...owner, street: "Other Street 2", name: '<b>"Owner"</b>' }));
  const changed = await request("/impressum");
  assert.ok(changed.body.includes("Other Street 2"));
  assert.ok(!changed.body.includes(owner.street));
  assert.ok(changed.body.includes("&lt;b&gt;&quot;Owner&quot;&lt;/b&gt;"));
  assert.ok(!changed.body.includes('<b>"Owner"</b>'));
  // Without a readable owner file the page is a server error, never a text with holes.
  rmSync(ownerFile);
  const logged = t.mock.method(console, "error", () => {});
  const broken = await request("/privacy");
  assert.equal(broken.status, 500);
  assert.doesNotMatch(broken.body, /Privacy policy|Controller/);
  assert.match(String(logged.mock.calls[0]?.arguments[0]), /Owner file .*cannot read file \(ENOENT\)/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("only the four exact paths are legal pages; near misses stay behind the login", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  for (const path of ["/privacy/", "/Privacy", "/imprint.html", "/legal/privacy.html", "/site/../legal/imprint.html"]) {
    const result = await request(path, { cookie: "aresium_session=test-legal-miss" });
    assert.ok([303, 403, 404].includes(result.status), `${path} answered ${result.status}`);
    assert.doesNotMatch(result.body, /OWNER_|Information pursuant/);
  }
});

test("search engines and visitors get the app's page at aresium.de/ itself, with robots.txt, a sitemap and an icon", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const root = await request("/");
  assert.equal(root.status, 200);
  assert.match(String(root.headers["content-type"]), /text\/html/);
  assert.match(root.body, /<h1>Aresium<\/h1>/);
  assert.doesNotMatch(root.body, /noindex/);
  assert.equal(fetch.mock.callCount(), 0, "no session cookie: no login check");
  // With a session cookie the gate decides; an ended session goes to /login as before.
  const ended = await request("/", { cookie: "aresium_session=test-root-ended" });
  assert.equal(ended.status, 303);
  assert.equal(ended.headers.location, "/login");
  // A live session still gets the owner's dashboard at /, not the app's page.
  fetch.mock.mockImplementation(async () => authResponse(200));
  const owner = await request("/", { cookie: "aresium_session=test-root-owner" });
  assert.equal(owner.status, 200);
  assert.match(owner.body, /^<!DOCTYPE html>[\s\S]*<title>Aresium<\/title>/);
  assert.doesNotMatch(owner.body, /<h1>Aresium<\/h1>|application\/ld\+json/, "not the welcome page");
  fetch.mock.mockImplementation(async () => authResponse(401));
  const robots = await request("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(String(robots.headers["content-type"]), /text\/plain/);
  assert.match(robots.body, /^Disallow: \/api\/$/m);
  assert.match(robots.body, /^Sitemap: https:\/\/aresium\.de\/sitemap\.xml$/m);
  const sitemap = await request("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.equal(sitemap.headers["content-type"], "application/xml; charset=utf-8");
  assert.deepEqual([...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => loc),
    ["https://aresium.de/", "https://aresium.de/demo"]);
  const proof = await request("/google8ed226c085ccbdc9.html");
  assert.equal(proof.status, 200);
  assert.equal(proof.body, "google-site-verification: google8ed226c085ccbdc9.html");
  const icon = await request("/favicon.ico");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers["content-type"], "image/png");
});

test("the front page tells search engines what the app is, and says on its own line that payments stay on the iPhone", async (t) => {
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const { body } = await request("/");
  const data = JSON.parse(body.match(/<script type="application\/ld\+json">([^<]*)<\/script>/)?.[1] ?? "null");
  assert.equal(data["@type"], "MobileApplication");
  assert.equal(data.name, "Aresium");
  assert.equal(data.applicationCategory, "FinanceApplication");
  assert.equal(data.operatingSystem, "iOS");
  assert.equal(data.downloadUrl, APP_STORE);
  assert.equal(data.screenshot.length, 6);
  assert.match(body, /<p class="local"><strong>Your payments never leave your iPhone\.<\/strong> No bank login, no account,\s+no Aresium server: we never see them\.<\/p>/);
});

test("a public address that names no file answers 404 and the server keeps running", async (t) => {
  // Before: a missing file under a public folder rejected outside the handler's catch, which stopped Node
  // (review 261209-2218 #1).
  t.mock.method(globalThis, "fetch", async () => authResponse(401));
  const failures: unknown[] = [];
  const onRejection = (reason: unknown) => failures.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    for (const path of ["/site/missing.jpg", "/fonts/missing.ttf", "/site/", "/app/%E0", "/forms/x%2Fy"]) {
      const result = await request(path);
      assert.equal(result.status, 404, path);
    }
    // An encoded slash can't move a step out of the public folder it was judged by: web/public/index.html is the
    // dashboard's page and needs a login.
    for (const path of ["/app/..%2Findex.html", "/site/..%2f..%2fpublic/index.html", "/brand/.%2F..%2Findex.html"]) {
      const result = await request(path);
      assert.equal(result.status, 404, path);
    }
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(failures, [], "no promise escaped the handler");
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});
