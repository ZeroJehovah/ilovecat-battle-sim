import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../tools/ilovecat-workbench.user.js", import.meta.url), "utf8");
const indexUrl = "https://github.com/ZeroJehovah/ilovecat-battle-sim-docs/raw/main/strategies/index.json";
const storageKey = "ilovecat-online-strategies-v1";
const expiry = "2030-01-07T00:00:00+08:00";

function element(tag = "div") {
  const node = {
    tag, children: [], dataset: {}, className: "", textContent: "", hidden: false,
    append(...children) { this.children.push(...children.flatMap((child) => child.tag === "fragment" ? child.children : [child])); },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    setAttribute() {}, removeAttribute() {}, remove() {},
    querySelectorAll(selector) {
      return this.children.flatMap((child) => {
        const matches = selector.startsWith(".") ? child.className?.split(" ").includes(selector.slice(1)) : child.tag === selector;
        return [...(matches ? [child] : []), ...(child.querySelectorAll?.(selector) ?? [])];
      });
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
  };
  node.classList = {
    contains: (name) => node.className.split(" ").includes(name),
    toggle(name, enabled = !node.classList.contains(name)) {
      node.className = [...new Set([...node.className.split(" ").filter((value) => value && value !== name), ...(enabled ? [name] : [])])].join(" ");
    },
    add: (...names) => names.forEach((name) => node.classList.toggle(name, true)),
    remove: (...names) => names.forEach((name) => node.classList.toggle(name, false)),
  };
  return node;
}

function fixture() {
  const entry = (id, expiresAt) => ({
    id, title: id, description: "Cached strategy", expiresAt,
    file: `${id}.user-strategy.json`, rawUrl: indexUrl.replace("index.json", `${id}.user-strategy.json`),
    stage: { id: 9001, name: "Boss" }, team: [{ id: "c1", name: "Cat", level: 10 }], tags: [],
  });
  const index = {
    format: "ilovecat-strategy-index", version: 1, updatedAt: "2030-01-01T00:00:00Z",
    roster: { capturedAt: "2030-01-01T00:00:00Z", levels: {} },
    strategies: [entry("boss-active", expiry), entry("boss-expired", "2029-01-01T00:00:00Z")],
  };
  const strategy = JSON.stringify({
    format: "ilovecat-battle-strategy", version: 1, stageId: 9001,
    team: [{ id: "c1", level: 10 }], items: [], policy: { priority: ["c1"] },
  });
  return new Map([[indexUrl, { text: JSON.stringify(index), etag: 'W/"index-1"' }],
    ...index.strategies.map((entry) => [entry.rawUrl, { text: strategy, etag: `"${entry.id}-1"` }])]);
}

function harness({ storage = new Map(), remote = fixture(), failWrite = false } = {}) {
  const requests = [];
  const writes = [];
  const timers = new Map();
  let time = Date.parse("2030-01-01T00:00:00Z");
  let nextTimer = 0;
  let validations = 0;
  const ui = Object.fromEntries(["onlineStageFilters", "onlineStrategies", "onlineStrategyNotice", "executionPanel",
    "loadStrategy", "strategyFile", "runStatus", "run", "autoRun", "stop", "localFileStatus", "itemWarning",
    "summaryName", "summaryStage", "summaryTeam"].map((name) => [name, element()]));
  ui.tabs = [];
  ui.views = [];
  const context = vm.createContext({
    window: {}, document: { createElement: element, createDocumentFragment: () => element("fragment") },
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [time])); } static now() { return time; } },
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    GM_getValue: async (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: async (key, value) => {
      if (failWrite) throw new Error("Storage full");
      writes.push(key); storage.set(key, value);
    },
    GM_xmlhttpRequest(options) {
      requests.push({ url: options.url, method: options.method });
      const reply = remote.get(options.url);
      if (typeof reply === "function") return reply(options);
      if (!reply) return options.onerror();
      options.onload({ status: reply.status ?? 200, responseText: options.method === "HEAD" ? "" : reply.text,
        responseHeaders: `ETag: ${reply.etag ?? ""}\r\nLast-Modified: ${reply.lastModified ?? ""}\r\nSet-Cookie: private=secret` });
    },
    testUi: ui,
    testValidate: async () => { validations++; return { valid: true }; },
  });
  const bootStart = source.indexOf("  const ui = createUi();");
  const bootEnd = source.indexOf("  function createUi()", bootStart);
  assert.ok(bootStart >= 0 && bootEnd > bootStart);
  const script = source.slice(0, bootStart) + "const ui = testUi;\n" + source.slice(bootEnd);
  vm.runInContext(script.replace(/\}\)\(\);\s*$/, `
    validateFromUi = testValidate;
    globalThis.api = { showTab, checkOnlineStrategies, pullOnlineStrategies, selectOnlineStrategy,
      getState: () => ({ cache: onlineStrategyCache, selectedId: selectedOnlineStrategyId, text: activeStrategyText }) };
  })();`), context);
  return { api: context.api, ui, requests, writes, storage, remote, validations: () => validations,
    expire() { time = Date.parse(expiry); for (const callback of [...timers.values()]) callback(); } };
}

test("entering the online tab only checks headers and leaves an empty cache empty", async () => {
  const h = harness();
  h.api.showTab("online");
  await h.api.checkOnlineStrategies();
  assert.deepEqual(h.requests, [{ url: indexUrl, method: "HEAD" }]);
  assert.equal(h.writes.length, 0);
  assert.equal(h.api.getState().cache, null);
  assert.equal(h.ui.onlineStageFilters.querySelectorAll(".refresh-strategies").length, 1);
  assert.match(h.ui.onlineStrategyNotice.textContent, /手动拉取/);
  await assert.rejects(h.api.selectOnlineStrategy("boss-active"), /先手动拉取/);
  assert.equal(h.requests.length, 1);
});

test("manual pulls persist complete details and expiry; reloaded selections and expiry use local data", async () => {
  const h = harness();
  await h.api.pullOnlineStrategies();
  assert.deepEqual(h.requests.map((request) => request.method), ["GET", "GET", "GET"]);
  assert.deepEqual(h.writes, [storageKey]);
  const saved = JSON.parse(h.storage.get(storageKey));
  assert.equal(saved.index.strategies[0].expiresAt, expiry);
  assert.equal(Object.keys(saved.documents).length, 2);
  assert.equal(JSON.parse(saved.documents["boss-active"].text).policy.priority[0], "c1");
  assert.doesNotMatch(h.storage.get(storageKey), /Set-Cookie|private=secret/);

  // An old pull timestamp never causes an automatic GET or invalidates valid strategies.
  saved.pulledAt = "2029-01-01T00:00:00Z";
  h.storage.set(storageKey, JSON.stringify(saved));
  const reloaded = harness({ storage: h.storage });
  await reloaded.api.checkOnlineStrategies();
  assert.ok(reloaded.requests.every((request) => request.method === "HEAD"));
  assert.equal(reloaded.ui.onlineStrategies.querySelectorAll(".online-strategy").length, 1);
  reloaded.requests.length = 0;
  await reloaded.api.selectOnlineStrategy("boss-active");
  assert.equal(reloaded.validations(), 1);
  assert.equal(reloaded.requests.length, 0);
  assert.equal(reloaded.api.getState().selectedId, "boss-active");
  reloaded.expire();
  assert.equal(reloaded.api.getState().selectedId, "");
  assert.equal(reloaded.ui.onlineStrategies.querySelectorAll(".online-strategy").length, 0);
  await assert.rejects(reloaded.api.selectOnlineStrategy("boss-active"), /已过期/);
  assert.equal(reloaded.requests.length, 0);
});

test("index and detail updates only prompt without changing the cached or selected strategy", async () => {
  for (const changedUrl of [indexUrl, indexUrl.replace("index.json", "boss-active.user-strategy.json")]) {
    const h = harness();
    await h.api.pullOnlineStrategies();
    await h.api.selectOnlineStrategy("boss-active");
    const saved = h.storage.get(storageKey);
    h.requests.length = 0;
    h.remote.get(changedUrl).etag = '"updated"';
    await h.api.checkOnlineStrategies();
    assert.ok(h.requests.every((request) => request.method === "HEAD"));
    assert.match(h.ui.onlineStrategyNotice.textContent, /有更新/);
    assert.equal(h.storage.get(storageKey), saved);
    assert.equal(h.writes.length, 1);
    assert.equal(h.api.getState().selectedId, "boss-active");
    assert.equal(h.api.getState().cache.indexRevision.etag, 'W/"index-1"');
  }
});

test("failed downloads, mismatched teams and failed storage writes preserve the previous generation", async () => {
  const initial = harness();
  await initial.api.pullOnlineStrategies();
  for (const failure of ["network", "team", "storage"]) {
    const h = harness({ storage: new Map(initial.storage), failWrite: failure === "storage" });
    await h.api.selectOnlineStrategy("boss-active");
    const saved = h.storage.get(storageKey);
    const activeUrl = indexUrl.replace("index.json", "boss-active.user-strategy.json");
    if (failure === "network") h.remote.delete(activeUrl);
    if (failure === "team") h.remote.get(activeUrl).text = h.remote.get(activeUrl).text.replace('"level":10', '"level":11');
    await assert.rejects(h.api.pullOnlineStrategies());
    assert.equal(h.storage.get(storageKey), saved);
    assert.equal(h.writes.length, 0);
    assert.equal(h.api.getState().selectedId, "boss-active");
    assert.match(h.ui.onlineStrategyNotice.textContent, /原缓存已保留/);
    assert.equal(h.ui.onlineStageFilters.querySelectorAll(".refresh-strategies").length, 1);
  }
});

test("corrupt cached details are refused without an automatic download", async () => {
  const initial = harness();
  await initial.api.pullOnlineStrategies();
  const cache = JSON.parse(initial.storage.get(storageKey));
  delete cache.documents["boss-active"];
  const h = harness({ storage: new Map([[storageKey, JSON.stringify(cache)]]) });
  await h.api.checkOnlineStrategies();
  assert.equal(h.api.getState().cache, null);
  assert.ok(h.requests.every((request) => request.method === "HEAD"));
  await assert.rejects(h.api.selectOnlineStrategy("boss-active"), /先手动拉取/);
});

test("missing update headers and check failures leave cached selections usable", async () => {
  const h = harness();
  await h.api.pullOnlineStrategies();
  await h.api.selectOnlineStrategy("boss-active");
  h.remote.get(indexUrl).etag = "";
  await h.api.checkOnlineStrategies();
  assert.match(h.ui.onlineStrategyNotice.textContent, /无法确认/);
  h.remote.delete(indexUrl);
  await h.api.checkOnlineStrategies();
  assert.match(h.ui.onlineStrategyNotice.textContent, /检查更新失败/);
  assert.equal(h.api.getState().selectedId, "boss-active");
  await h.api.selectOnlineStrategy("boss-active");
});

test("a late check cannot overwrite a successful manual pull notice", async () => {
  const h = harness();
  await h.api.pullOnlineStrategies();
  const reply = h.remote.get(indexUrl);
  let pending;
  h.remote.set(indexUrl, (options) => {
    if (options.method === "HEAD") pending = options;
    else options.onload({ status: 200, responseText: reply.text, responseHeaders: 'etag: "index-new"' });
  });
  const check = h.api.checkOnlineStrategies();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(pending);
  await h.api.pullOnlineStrategies();
  pending.onload({ status: 200, responseHeaders: 'etag: "index-stale"' });
  await check;
  assert.equal(h.ui.onlineStrategyNotice.textContent, "策略已拉取并保存到本地。");
  assert.equal(h.api.getState().cache.indexRevision.etag, '"index-new"');
});

test("concurrent manual pulls share one download and hide refresh until the complete cache is saved", async () => {
  const h = harness();
  const reply = h.remote.get(indexUrl);
  let pending;
  h.remote.set(indexUrl, (options) => { pending = options; });
  const first = h.api.pullOnlineStrategies();
  const second = h.api.pullOnlineStrategies();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.requests.length, 1);
  assert.equal(h.ui.onlineStageFilters.querySelectorAll(".refresh-strategies").length, 0);
  assert.equal(h.ui.onlineStrategies.classList.contains("loading"), true);
  assert.equal(h.writes.length, 0);
  pending.onload({ status: 200, responseText: reply.text, responseHeaders: `etag: ${reply.etag}` });
  await Promise.all([first, second]);
  assert.equal(h.writes.length, 1);
  assert.equal(h.ui.onlineStageFilters.querySelectorAll(".refresh-strategies").length, 1);
  assert.equal(h.ui.onlineStrategies.classList.contains("loading"), false);
});

test("a successful manual update replaces removed entries and expiry together", async () => {
  const h = harness();
  await h.api.pullOnlineStrategies();
  await h.api.selectOnlineStrategy("boss-active");
  const next = JSON.parse(h.remote.get(indexUrl).text);
  next.strategies = [next.strategies[0]];
  next.strategies[0].expiresAt = "2029-12-31T00:00:00Z";
  h.remote.set(indexUrl, { text: JSON.stringify(next), etag: '"index-2"' });
  await h.api.checkOnlineStrategies();
  assert.equal(h.api.getState().selectedId, "boss-active");
  await h.api.pullOnlineStrategies();
  const saved = JSON.parse(h.storage.get(storageKey));
  assert.deepEqual(Object.keys(saved.documents), ["boss-active"]);
  assert.equal(saved.index.strategies[0].expiresAt, "2029-12-31T00:00:00Z");
  assert.equal(h.api.getState().selectedId, "");
  assert.equal(h.ui.onlineStrategies.querySelectorAll(".online-strategy").length, 0);
});
