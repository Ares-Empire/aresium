/* Aresium — version 2 lookup adapter. The server supplies every dashboard number.
   The generated sample supplies the same payload when opened from file:// and on the demo (/demo, see below). */
(function () {
  "use strict";

  // The demo (aresium.de/demo, no account): the made-up sample instead of /api/data, a band that says so, and the
  // page's own API requests answered here in the browser (a transaction's details from the sample; any change is
  // refused with a "log in" message), so nothing reaches the server and nothing is saved. src/web/server.ts serves it.
  const DEMO = location.pathname === "/demo";
  const DEMO_REFUSAL = window.AresiumLanguage?.t("Log in to save changes. This demo uses sample data.")
    || "Log in to save changes. This demo uses sample data.";
  // Where the band's App Store badge goes: aresium.de/app, as GET_APP in src/web/links.ts, which the server sends on to
  // the App Store (APP_STORE there; the TestFlight request form if that is ever unset again).
  const GET_APP = "/app";

  function adaptDashboard(data) {
    if (!data || data.version !== 2)
      throw new Error("Expected dashboard version 2");
    const categories = data.categories;
    const months = data.months.map(
      (m) => {
        if (!window.AresiumLanguage)
          return m;
        const date = new Date(Date.UTC(m.year, m.month, 1));
        const locale = window.AresiumLanguage.locale;
        return {
          ...m,
          label: new Intl.DateTimeFormat(
            locale,
            {
              month: "short",
              year: "numeric",
              timeZone: "UTC"
            }).format(date),
          short: new Intl.DateTimeFormat(locale, {
            month: "short",
            timeZone: "UTC"
          }).format(date)
        };
      });
    const catByName = Object.fromEntries(categories.map((c) => [c.name, c]));
    const incomeMeta = Object.fromEntries(data.incomeBuckets.map((c) => [c.name, c]));
    const INCOME_META = {
      Refunds: {
        name: "Refunds",
        icon: "RotateCcw",
        color: "#34E27A",
        kind: "income"
      },
      Other: {
        name: "Other",
        icon: "CircleHelp",
        color: "#9AA6B8",
        kind: "income"
      },
    };
    const incomeBucketMeta = (name) => catByName[name] || incomeMeta[name] || INCOME_META[name]
      || {
      name,
      icon: "Tag",
      color: "#34E27A",
      kind: "income"
    };
    // Retain the old transaction shapes; v2's listing indexes stay in the payload.
    const transactions = data.transactions.map((t) => ({
      ...t
    }));
    const zeroDays = (key) => new Array(months.find((m) => m.key === key).days).fill(0);
    const monthSeries = (table, name) => table[name] ? table[name].months : months.map(() => 0);
    const daySeries = (table, name, key) => table[name] ? table[name].days[key] : zeroDays(key);
    const monthList = (table, name) => {
      const series = monthSeries(table, name);
      return months.map((m, i) => ({
        ...m,
        total: series[i]
      })).filter((m) => m.total > 0);
    };
    const categoryRows = (totals) => totals.map(({ name, total }) => ({
      ...catByName[name],
      total
    }));
    const incomeRows = (totals) => totals.map(({ name, total }) => ({
      ...incomeBucketMeta(name),
      total
    }));
    const monthTransactions = (name, key, income) => data.transactions
      .map((t, i) => ({
        t,
        i
      }))
      .filter(
        ({ t }) => t.month === key && (income ? t.incomeBuckets : t.categoriesIn).indexOf(name) !== -1)
      .map(
        ({ t, i }) => ({
          ...transactions[i],
          day: t.day,
          tagged: (income ? t.incomeBuckets[0] : t.categoryName) !== name
        }))
      .sort((a, b) => a.day - b.day);
    // This legacy helper also accepts negative transactions and arbitrary objects.
    const primaryBucketByCategory = Object.fromEntries(
      categories.map(
        (c) => [
          c.name,
          c.kind === "income" || c.kind === "transfer" || c.name === "Tax" ? c.name : "Refunds"
        ]));
    const incomeBucketOf = (t) => !t.categoryName || t.categoryName === "Uncategorised"
      ? "Other"
      : primaryBucketByCategory[t.categoryName] || (t.categoryName === "Tax" ? "Tax" : "Refunds");
    return {
      categories,
      catByName,
      months,
      transactions,
      pick: data.pick,
      raw: data,
      nameGroups: data.nameGroups || {},
      ownNames: data.ownNames,
      subtractPaybacks: data.subtractPaybacks !== false,
      // Euros linked as paid back on one side, in one month or (no key) in all of them.
      paybackLinked: (side, key) => transactions.reduce((cents, t) => {
        if (key && t.month !== key) return cents;
        const links = side === "income" ? (t.amount > 0 ? t.paysBack : null) : (t.amount < 0 ? t.paidBackBy : null);
        return cents + (links || []).reduce((n, link) => n + Math.round(link.amount * 100), 0);
      }, 0) / 100,
      monthlyAverage: data.monthlyAverage,
      fixedCosts: data.fixedCosts,
      today: data.today,
      monthExpense: (key) => data.byMonth[key] ? data.byMonth[key].expense : 0,
      monthEndBalance: (key) => data.byMonth[key] ? data.byMonth[key].endBalance : 0,
      dayExpenseSeries: (key) => data.byMonth[key].dayExpense,
      dayBalanceSeries: (key) => data.byMonth[key].dayBalance,
      categoryMonthSeries: (cat) => monthSeries(data.spend, cat),
      categoryDaySeries: (cat, key) => daySeries(data.spend, cat, key),
      categoryTotalsAll: () => categoryRows(data.total.categories),
      categoryTotalsMonth: (key) => categoryRows(data.byMonth[key] ? data.byMonth[key].categories : []),
      expenseTotal: (key) => !key ? data.total.expense : data.byMonth[key] ? data.byMonth[key].expense : 0,
      incomeTotalPrimary: (key) => !key ? data.total.income : data.byMonth[key] ? data.byMonth[key].income : 0,
      categoryMonthList: (cat) => monthList(data.spend, cat),
      categoryMonthTransactions: (cat, key) => monthTransactions(cat, key, false),
      incomeBucketOf,
      incomeBucketMeta,
      incomeDaySeries: (key) => data.byMonth[key].dayIncome,
      incomeTotalsAll: () => incomeRows(data.total.incomeBuckets),
      incomeTotalsMonth: (key) => incomeRows(
        !key
          ? data.total.incomeBuckets
          : data.byMonth[key] ? data
            .byMonth[key].incomeBuckets : []),
      incomeBucketMonthSeries: (bucket) => monthSeries(data.income, bucket),
      incomeBucketDaySeries: (bucket, key) => daySeries(data.income, bucket, key),
      incomeBucketMonthList: (bucket) => monthList(data.income, bucket),
      incomeBucketMonthTransactions: (bucket, key) => monthTransactions(bucket, key, true),
      overviewMonthExpense: data.overview.expense,
      overviewMonthBalance: data.overview.balance,
      overviewMonthIncome: data.overview.income,
    };
  }

  // Synchronous initial load keeps the object available to the existing React modules.
  // Opened as a local file → the generated sample. On the live site a failed load shows an
  // error instead: made-up numbers must never look like real ones.
  function loadDashboard() {
    if (location.protocol === "file:")
      return window.AresiumSample;
    if (DEMO)
      return loadSample();
    let status = "no response";
    try {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/data", false);
      xhr.setRequestHeader("Accept-Language", window.AresiumLanguage?.language || "en");
      xhr.send(null);
      status = xhr.status;
      if (xhr.status === 200) {
        const data = JSON.parse(xhr.responseText);
        if (data && data.version === 2)
          return data;
        status = "unexpected format";
      }
    } catch (e) { /* network error: reported below */ }
    document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">Could not load your data (' +
      status
      + '). Reload the page to try again.</p>';
    throw new Error("Aresium: /api/data failed (" + status + ")");
  }

  function loadSample() {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "app/dashboard.sample.json", false);
    xhr.send(null);
    if (xhr.status !== 200) {
      document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">Could not load the demo (' +
        xhr.status
        + '). Reload the page to try again.</p>';
      throw new Error("Aresium: the demo sample failed (" + xhr.status + ")");
    }
    return JSON.parse(xhr.responseText);
  }

  // The demo's answers to the page's API requests (same shapes as the server's, docs/API-DATA.md).
  function startDemo(sample) {
    window.AresiumDemo = true;
    document.documentElement.classList.add("demo");
    const band = document.createElement("div");
    band.className = "demo-band";
    const tr = (s) => window.AresiumLanguage?.t(s) || s;
    // Apple's badge in the page's language: its German one (unaltered, same size) on German pages, else the English.
    const badge = window.AresiumLanguage?.language === "de"
      ? "/site/app-store-badge-de.svg"
      : "/site/app-store-badge.svg";
    band.innerHTML = '<span class="demo-dot"></span><span><b>' + tr("Sample data") + '</b> · '
      + tr("a made-up account to look around")
      + '</span>'
      + '<a href="'
      + GET_APP
      + '"><img src="'
      + badge
      + '" alt="'
      + tr("Download on the App Store")
      + '" width="120" height="40"></a>';
    document.body.appendChild(band);

    // Import: the file picker does not open in the demo (nothing would be sent anyway); a note says why instead.
    const note = (text) => {
      const toast = document.createElement("div");
      toast.className = "import-toast err";
      toast.setAttribute("role", "status");
      toast.textContent = text;
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 4200);
    };
    document.addEventListener(
      "click",
      (e) => {
        if (e.target instanceof HTMLInputElement && e.target.type === "file") {
          e.preventDefault();
          note(DEMO_REFUSAL);
        }
      },
      true);

    const colorOf = Object.fromEntries(sample.categories.map((c) => [c.name, c.color]));
    const detail = (id) => {
      const t = sample.transactions.find((x) => String(x.id) === id);
      if (!t)
        return null;
      return {
        id: t.id,
        place: t.place,
        amount: t.amount,
        currency: "EUR",
        bookingDate: t.date,
        valueDate: t.date,
        balance: null,
        category: t.categoryName,
        categoryColor: colorOf[t.categoryName] || "#9AA6B8",
        tags: t.tags || [],
        categorySource: "rule",
        categorized: true,
        description: t.place,
        counterparty: t.place,
        account: "Sample account",
        iban: null,
        source: "bank",
        city: t.city || null,
        country: "DE",
        trip: null,
        tripKind: null,
        placeType: null,
        recurring: false,
        externalId: null,
        raw: null,
      };
    };
    const reply = (status, body) => Promise.resolve(
      new Response(
        JSON.stringify(body),
        {
          status,
          headers: {
            "Content-Type": "application/json; charset=utf-8"
          }
        }));
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
        return realFetch(input, init);
      const method = String((init && init.method) || (typeof input === "string" ? "GET" : input.method)).toUpperCase();
      if (method === "POST" && url.pathname === "/api/selection") {
        const body = JSON.parse(init.body);
        const preview = sample.selectionPreviews?.[(body.ids || []).slice().sort().join("|")];
        return preview ? reply(200, preview) : reply(403, {
          error: DEMO_REFUSAL
        });
      }
      if (method === "POST" && url.pathname === "/api/paybacks/preview") {
        const body = JSON.parse(init.body);
        const key = (ids) => ids.slice().sort().join("|");
        const choice = sample.demoPaybacks?.choices[key(body.ids || [])];
        const plan = body.others?.length ? sample.demoPaybacks?.plans[key([...body.ids, ...body.others])] : null;
        if (choice && (!body.others?.length || plan)
          && (body.amount === undefined || body.amount === plan?.linked))
          return reply(
            200,
            {
              ...choice,
              group: choice.group.map((id) => sample.transactions.find((p) => p.id === id)),
              candidates: choice.candidates.map((id) => sample.transactions.find((p) => p.id === id)),
              plan
            });
        return reply(403, {
          error: DEMO_REFUSAL
        });
      }
      const one = url.pathname.match(/^\/api\/transaction\/([^/]+)$/);
      if (method === "GET" && url.pathname === "/api/data")
        return reply(200, sample);
      if (method === "GET" && one) {
        const d = detail(decodeURIComponent(one[1]));
        return d ? reply(200, d) : reply(404, {
          error: "not found"
        });
      }
      return reply(403, {
        error: DEMO_REFUSAL
      });
    };
  }

  // Preserve the object captured by the desktop and mobile modules across refreshes.
  function applyDashboard(data) {
    const built = adaptDashboard(data);
    if (!window.AresiumData)
      window.AresiumData = {};
    Object.keys(window.AresiumData).forEach(
      (k) => {
        if (k !== "refresh" && !(k in built))
          delete window.AresiumData[k];
      });
    Object.assign(window.AresiumData, built);
  }
  // Answers can arrive out of order: one that started before the answer on screen is out of date and is dropped.
  let startedRefreshes = 0;
  let shownRefresh = 0;
  async function refresh() {
    const request = ++startedRefreshes;
    const res = await fetch(
      "/api/data",
      {
        cache: "no-store",
        headers: {
          "Accept-Language": window.AresiumLanguage?.language || "en"
        }
      });
    if (!res.ok)
      throw new Error("data refresh failed (" + res.status + ")");
    const data = await res.json();
    if (request < shownRefresh)
      return;
    shownRefresh = request;
    applyDashboard(data);
    if (window.dispatchEvent)
      window.dispatchEvent(new Event("aresium:data"));
  }
  const initial = loadDashboard();
  if (DEMO)
    startDemo(initial);
  applyDashboard(initial);
  window.AresiumData.refresh = refresh;
})();
