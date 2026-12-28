const assert = require("node:assert/strict");
const test = require("node:test");
const BoardStore = require("../lib/board-store");

const epoch = Date.parse("2026-12-28T15:00:00Z");
function response() {
  const xml = '<Schedules><Stop id="572" name="Piotrkowska Centrum"/></Schedules>';
  return new Response(xml, { headers: { Date: new Date(epoch).toUTCString() } });
}

test("share only recent boards, using the original timestamp and canonical stop number", async () => {
  let now = epoch + 5000;
  let loads = 0;
  const store = new BoardStore({
    now: () => now,
    load: async id => ({ id, version: ++loads, observedAt: epoch })
  });

  const first = await store.get("0572");
  now = epoch + 9999;
  assert.equal(await store.get(572), first);
  assert.equal((await store.get("573")).id, "573");
  now++;
  assert.equal((await store.get("572")).version, 3);
  assert.equal((await store.get("572")).version, 4);
  assert.equal(first.observedAt, epoch);
});

test("bound the cache even when many stops are requested in one burst", async () => {
  const store = new BoardStore({ now: () => epoch, load: async () => ({ observedAt: epoch }) });
  for (let id = 1; id <= 100; id++) await store.get(id);
  assert.equal(store.cache.size, 64);
  assert.ok(!store.cache.has("1"));
  assert.ok(store.cache.has("100"));
});

test("simultaneous clients share a single retry after a transient failure", async t => {
  const waits = [];
  const store = new BoardStore({ now: () => epoch, wait: async ms => waits.push(ms) });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) return new Response("maintenance", { status: 503 });
    return response();
  });
  const [a, b] = await Promise.all([store.get(572), store.get("0572")]);
  assert.equal(a.stopName, "Piotrkowska Centrum");
  assert.equal(a, b);
  assert.equal(await store.get(572), a);
  assert.deepEqual(waits, [1000]);
  assert.equal(calls, 2);
});

test("retry a timeout or transport failure only once and release the pending request", async t => {
  const store = new BoardStore({ now: () => epoch, wait: async () => {} });
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  fetch.mock.mockImplementationOnce(async () => { throw new DOMException("timeout", "TimeoutError"); });
  await assert.rejects(store.get(572), /fetch failed/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(store.pending.size, 0);
  assert.equal(store.cache.size, 0);
  fetch.mock.mockImplementation(response);
  assert.equal((await store.get(572)).stopName, "Piotrkowska Centrum");
});

test("HTTP client errors and malformed data are not retried or cached", async t => {
  const store = new BoardStore({ now: () => epoch, wait: async () => assert.fail("unexpected retry") });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("<broken>"));
  fetch.mock.mockImplementationOnce(async () => new Response("", { status: 404 }));
  await assert.rejects(store.get(572), /404/);
  await assert.rejects(store.get(572), /Unclosed root tag/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(store.cache.size, 0);
});

for (const [status, retryAfter, seconds] of [
  [429, "25", 25],
  [429, null, 60],
  [503, new Date(epoch + 45000).toUTCString(), 45]
]) {
  test(`honor HTTP ${status} Retry-After ${retryAfter} across stops`, async t => {
    let now = epoch;
    const store = new BoardStore({ now: () => now, wait: async () => assert.fail("unexpected retry") });
    const fetch = t.mock.method(globalThis, "fetch", response);
    const headers = retryAfter ? { "retry-after": retryAfter } : {};
    fetch.mock.mockImplementationOnce(async () => new Response("", { status, headers }));
    await assert.rejects(store.get("1370"), new RegExp(String(status)));
    now += seconds * 1000 - 1;
    await assert.rejects(store.get(572), /temporarily unavailable/);
    assert.equal(fetch.mock.callCount(), 1);
    now++;
    await store.get(572);
    assert.equal(fetch.mock.callCount(), 2);
  });
}

test("do not serve or cache stale, missing or implausibly future ITS timestamps", async () => {
  for (const observedAt of [undefined, NaN, epoch - 90000, epoch + 5001]) {
    const store = new BoardStore({ now: () => epoch, load: async () => ({ observedAt }) });
    await assert.rejects(store.get(572), /Stale ITS response/);
    assert.equal(store.cache.size, 0);
    assert.equal(store.pending.size, 0);
  }
});

test("discard a cached response after the system clock moves backwards", async () => {
  let now = epoch;
  let loads = 0;
  const store = new BoardStore({ now: () => now, load: async () => ({ observedAt: now, loads: ++loads }) });
  await store.get(572);
  now -= 3600000;
  assert.equal((await store.get(572)).loads, 2);
});
