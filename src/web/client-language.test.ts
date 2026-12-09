import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { buildDashboard } from "../data/dashboard.js";

test("website initial load, refresh and import explicitly request English", async () => {
  const dashboard = buildDashboard({ months: [], categories: [], transactions: [], balanceByDay: {}, openingBalance: 0, databaseCategoryNames: [] });
  const requests: { url: string; headers: Record<string, string> }[] = [];
  class XHR {
    url = "";
    headers: Record<string, string> = {};
    status = 200;
    responseText = JSON.stringify(dashboard);
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader(name: string, value: string) { this.headers[name] = value; }
    send() { requests.push({ url: this.url, headers: this.headers }); }
  }
  const window = {} as { AresiumData: { refresh(): Promise<void> }; AresiumUpload: { send(files: unknown[]): Promise<void> } };
  const context = createContext({
    window, location: { protocol: "https:" }, navigator: { language: "de-DE" }, XMLHttpRequest: XHR,
    fetch: async (url: string, init: { headers: Record<string, string> }) => {
      requests.push({ url, headers: init.headers });
      return { ok: true, json: async () => url === "/api/data" ? dashboard : { results: [] } };
    },
  });
  for (const script of ["data.js", "upload.js"]) {
    runInContext(await readFile(new URL(`../../web/public/app/${script}`, import.meta.url), "utf8"), context);
  }
  await window.AresiumData.refresh();
  await window.AresiumUpload.send([{ name: "sample.csv", size: 10, text: async () => "sample" }]);
  assert.deepEqual(requests.map((r) => r.url), ["/api/data", "/api/data", "/api/import"]);
  for (const request of requests) assert.equal(request.headers["Accept-Language"], "en");
});

test("the demo's band shows Apple's App Store badge and its alt text in the page's language, linked to aresium.de/app", async () => {
  const dashboard = buildDashboard({ months: [], categories: [], transactions: [], balanceByDay: {}, openingBalance: 0, databaseCategoryNames: [] });
  const scripts = await Promise.all(["language.js", "data.js"].map((script) =>
    readFile(new URL(`../../web/public/app/${script}`, import.meta.url), "utf8")));
  for (const [language, badge, alt] of [
    ["en", "app-store-badge\\.svg", "Download on the App Store"],
    ["de", "app-store-badge-de\\.svg", "Laden im App Store"],
  ]) {
    const added: { className: string; innerHTML: string }[] = [];
    class XHR {
      url = "";
      status = 0;
      responseText = "";
      open(_method: string, url: string) { this.url = url; }
      send() {
        assert.equal(this.url, "app/dashboard.sample.json", "the demo reads only its sample");
        this.status = 200;
        this.responseText = JSON.stringify(dashboard);
      }
    }
    const context = createContext({
      window: { fetch: async () => { throw new Error("the demo must not ask the server"); } },
      location: { protocol: "https:", pathname: "/demo" },
      localStorage: { getItem: (key: string) => key === "aresium.language" ? language : null },
      document: {
        documentElement: { classList: { add() { } } },
        createElement: () => ({ className: "", innerHTML: "" }),
        body: { appendChild: (element: { className: string; innerHTML: string }) => added.push(element) },
        addEventListener() { },
      },
      XMLHttpRequest: XHR,
    });
    for (const script of scripts) runInContext(script, context);
    const band = added.find((element) => element.className === "demo-band");
    assert.ok(band, language);
    assert.match(band.innerHTML,
      new RegExp(`<a href="/app"><img src="/site/${badge}" alt="${alt}" width="120" height="40"></a>$`), language);
    assert.doesNotMatch(band.innerHTML, /Get the app|App bekommen/, language);
  }
});
