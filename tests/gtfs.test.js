const assert = require("node:assert/strict");
const { mkdtemp, readFile, readdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { buffer } = require("node:stream/consumers");
const test = require("node:test");
const { ZipFile } = require("yazl");
const { importSchedule } = require("../lib/gtfs-import");
const ScheduleCache = require("../lib/schedule-cache");

const monday = Date.parse("2026-12-28T04:00:00Z");
const fixture = {
  stop_times: `trip_id,departure_time,stop_id,stop_sequence,pickup_type,stop_headsign
a,05:51:00,572,12,0,
a,05:31:00,543,2,0,
b,06:15:00,543,3,1,
b,06:19:00,572,4,0,
c,25:10:00,543,5,0,"Zajezdnia, Łódź"
c,25:18:00,572,6,0,
d,05:42:00,543,20,0,
d,05:31:00,572,9,0,`,
  agency: "agency_timezone\nEurope/Warsaw",
  feed_info: "feed_start_date,feed_end_date,feed_version\n20261227,20271231,v1",
  stops: 'stop_id,stop_code,stop_name\n572,0423,"Kurczaki"\n543,0572,"Piotrkowska Centrum"',
  calendar_dates: "service_id,date,exception_type\nA,20261228,1",
  trips: `trip_id,route_id,service_id,trip_headsign
a,T,A,"Łódź ""Centrum"""
b,T,A,No pickup
c,B,A,Alternate destination
d,B,A,Kierunek`,
  routes: "route_id,route_short_name,route_type\nT,10B,0\nB,N3A,3"
};

function archive(overrides = {}) {
  const zip = new ZipFile();
  for (const [table, contents] of Object.entries({ ...fixture, ...overrides })) {
    if (contents !== null) {
      zip.addBuffer(Buffer.from("\uFEFF" + contents.replaceAll("\n", "\r\n") + "\r\n"), table + ".txt");
    }
  }
  zip.end();
  return buffer(zip.outputStream);
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "mmm-mpklodz-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("import exact public codes, CSV quotes, stop headsigns and non-terminal pickups", async t => {
  const path = join(await tempDir(t), "test.zip");
  await writeFile(path, await archive());
  const index = await importSchedule(path, ["572"]);
  assert.deepEqual(Object.keys(index.stops), ["572"]);
  const stop = index.stops["572"];
  assert.equal(stop.name, "Piotrkowska Centrum");
  assert.equal(stop.id, "543");
  assert.equal(index.stopTimeCount, 8);
  assert.deepEqual(stop.rows, [
    {
      tripId: "a", sequence: 2, seconds: 19860, service: "A", route: "10B", type: "tram",
      direction: 'Łódź "Centrum"'
    },
    {
      tripId: "c", sequence: 5, seconds: 90600, service: "A", route: "N3A", type: "bus",
      direction: "Zajezdnia, Łódź"
    }
  ]);
});

test("reject malformed archives, incomplete joins and ambiguous stop numbers", async t => {
  const path = join(await tempDir(t), "test.zip");
  for (const [changes, error] of [
    [{ stop_times: null }, /Missing/],
    [{ stops: fixture.stops + "\n570,572,Other" }, /ambiguous/],
    [{ trips: fixture.trips.replace("c,B,A", "c,B,X") }, /Incomplete/],
    [{ stop_times: fixture.stop_times.replace("25:10", "25:61") }, /departure time/],
    [{ agency: "agency_timezone\nAmerica/Chicago" }, /time zone/]
  ]) {
    await writeFile(path, await archive(changes));
    await assert.rejects(importSchedule(path, ["572"]), error);
  }
});

test("only explicit server configuration can enable or expand GTFS imports", () => {
  const entry = config => ({ module: "MMM-MPKLodz", config });
  const ignored = [entry({}), entry({ offlineFallback: "true" }),
    { ...entry({ offlineFallback: true }), disabled: true },
    { module: "other", config: { offlineFallback: true } },
    entry({ offlineFallback: true, stopId: "../../cache" })];
  assert.equal(ScheduleCache.forModules(ignored), null);
  const selected = ScheduleCache.forModules([...ignored, entry({ offlineFallback: true }),
    entry({ offlineFallback: true, stopId: "0572" }), entry({ offlineFallback: true, stopId: 1370 })]);
  assert.deepEqual(selected.codes, ["1370", "572"]);
});

test("share a background import, restart offline and revalidate the cached ZIP conditionally", async t => {
  const dir = await tempDir(t);
  const requests = [];
  let now = monday;
  const options = {
    dir, now: () => now,
    request: async (url, { headers }) => {
      requests.push({ url, headers });
      if (requests.length > 1) return new Response(null, { status: 304 });
      return new Response(await archive(), { headers: { etag: '"v1"', "last-modified": "Sun, 27 Dec 2026 10:00:00 GMT" } });
    }
  };
  const first = new ScheduleCache(["572"], options);
  await first.start();
  assert.equal(first.refresh(), first.pending);
  await Promise.all([first.refresh(), first.refresh()]);
  const restarted = new ScheduleCache(["572"], options);
  await restarted.start();
  assert.equal(requests.length, 1);
  assert.equal((await restarted.get("0572")).departures[0].clock, "05:31");
  assert.equal(await restarted.get("423"), null);
  const original = await readFile(first.file);
  now += 6 * 3600000;
  await restarted.refresh();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].headers["If-None-Match"], '"v1"');
  assert.equal(requests[1].headers["If-Modified-Since"], "Sun, 27 Dec 2026 10:00:00 GMT");
  assert.equal((await restarted.get("572"))?.departures.length ?? 0, 0);
  now += 12 * 3600000;
  assert.equal((await restarted.get("572")).departures[0].clock, "01:10");
  assert.equal(restarted.nextCheck, monday + 12 * 3600000);
  assert.deepEqual(await readFile(first.file), original);
});

test("damaged or out-of-date updates leave the working cache intact and back off", async t => {
  const dir = await tempDir(t);
  const warnings = [];
  let now = monday;
  const cache = new ScheduleCache(["572"], {
    dir, now: () => now, request: async () => new Response(await archive()),
    warn: (...args) => warnings.push(args)
  });
  await cache.start();
  await cache.pending;
  const before = await readFile(cache.file);
  for (const failure of [
    async () => new Response("bad zip"),
    async () => new Response(await archive({ calendar_dates: "service_id,date,exception_type\nA,20261227,1" })),
    async () => { throw new Error("offline"); }
  ]) {
    cache.request = failure;
    now = cache.nextCheck;
    await cache.refresh();
    assert.equal(cache.nextCheck, now + 900000);
    assert.equal(cache.refresh(), null);
    assert.deepEqual(await readFile(cache.file), before);
  }
  assert.equal(warnings.length, 3);
  assert.deepEqual(await readdir(dir), ["schedule-v1.json"]);
  now = monday + 18 * 3600000;
  assert.equal((await cache.get("572")).departures[0].clock, "01:10");
});

test("a new selection triggers an unconditional import and cannot expose other cached stops", async t => {
  const dir = await tempDir(t);
  const options = {
    dir, now: () => monday,
    request: async () => new Response(await archive(), { headers: { etag: '"v1"' } })
  };
  const first = new ScheduleCache(["572"], options);
  await first.start();
  await first.pending;
  let headers;
  const changed = new ScheduleCache(["423"], {
    ...options, request: (url, opts) => { headers = opts.headers; return options.request(); }
  });
  await changed.start();
  assert.equal(await changed.get("572"), null);
  await changed.pending;
  assert.deepEqual(headers, {});
  assert.equal((await changed.get("423")).stopName, "Kurczaki");
});

test("repair a corrupt local cache and allow a weekly service without exceptions", async t => {
  const dir = await tempDir(t);
  const warnings = [];
  const cache = new ScheduleCache(["572"], {
    dir, now: () => monday, warn: (...args) => warnings.push(args),
    request: async () => new Response(await archive({
      calendar_dates: null,
      calendar: "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        "A,1,1,1,1,1,0,0,20261227,20271231"
    }))
  });
  await writeFile(cache.file, "not json");
  await cache.start();
  assert.equal((await cache.get(572)).departures[0].clock, "05:31");
  assert.equal(warnings.length, 1);
  assert.equal(JSON.parse(await readFile(cache.file)).index.version, "v1");
});

test("serve a valid restart cache while revalidation is still pending", async t => {
  const dir = await tempDir(t);
  const first = new ScheduleCache(["572"], {
    dir, now: () => monday, request: async () => new Response(await archive())
  });
  await first.start();
  await first.pending;
  let finish;
  const restarted = new ScheduleCache(["572"], {
    dir, now: () => monday + 18 * 3600000, warn() {},
    request: () => new Promise(resolve => { finish = resolve; })
  });
  await restarted.start();
  assert.equal((await restarted.get("572")).departures[0].clock, "01:10");
  finish(new Response(null, { status: 503 }));
  await restarted.pending;
  assert.equal((await restarted.get("572")).departures[0].clock, "01:10");
});

test("upgrading a selected stop builds paths while static boards make no realtime requests", async t => {
  const dir = await tempDir(t);
  const codes = ["423", "572"];
  const calls = [];
  const options = {
    dir, now: () => monday, warn() {},
    request: async (url, opts) => {
      calls.push(url);
      if (url.endsWith(".zip")) {
        assert.deepEqual(opts.headers, {});
        return new Response(await archive(), { headers: { etag: '"unchanged"' } });
      }
      throw new Error("offline");
    }
  };
  const old = new ScheduleCache(codes, options);
  await old.start();
  await old.pending;
  assert.equal(old.cache.index.traces, undefined);
  const cache = new ScheduleCache(codes, { ...options, realtimeCodes: ["572"] });
  await cache.start();
  await cache.pending;
  const { traces, patterns } = cache.cache.index;
  assert.deepEqual(Object.keys(traces).sort(), ["a", "c"]);
  const trace = traces.a;
  const [stop, offset] = patterns[trace.pattern][2];
  assert.equal(stop, "543");
  assert.equal(trace.origin + offset, 19860);
  assert.equal((await cache.get(572, true)).departures[0].clock, "05:31");
  assert.equal((await cache.get(423, "realtime")).stopName, "Kurczaki");
  assert.equal(calls.length, 2);
  assert.equal((await cache.get(572, "realtime")).departures[0].clock, "05:31");
  assert.equal(calls.length, 4);
  const restarted = new ScheduleCache(codes, { ...options, realtimeCodes: ["572"] });
  await restarted.start();
  assert.equal(calls.length, 4);
  assert.deepEqual(restarted.cache.index.patterns, patterns);
});

test("enable realtime for explicitly selected public stop numbers only", () => {
  const cache = ScheduleCache.forModules(["realtime", true, "true", false].map((offlineFallback, i) => ({
    module: "MMM-MPKLodz", config: { stopId: "0" + (572 + i), offlineFallback }
  })));
  assert.deepEqual(cache.codes, ["572", "573"]);
  assert.deepEqual(cache.realtimeCodes, ["572"]);
});

test("an uncovered Warsaw midnight triggers one update and preserves yesterday's 25:10 across restart", async t => {
  const dir = await tempDir(t);
  let now = Date.parse("2026-12-28T22:50:00+01:00");
  const requests = [];
  const opts = {
    dir, now: () => now,
    request: async (url, { headers }) => {
      requests.push(headers);
      const data = requests.length === 1 ? {} : {
        feed_info: "feed_start_date,feed_end_date,feed_version\n20261229,20271231,v2",
        calendar_dates: "service_id,date,exception_type\nA,20261229,1",
        stop_times: fixture.stop_times.replace("05:31", "06:10")
      };
      return new Response(await archive(data), { headers: { etag: '"version"' } });
    }
  };
  const cache = new ScheduleCache(["572"], opts);
  await cache.start();
  await cache.pending;
  assert.equal(requests.length, 1);
  now = Date.parse("2026-12-29T00:01:00+01:00");
  await Promise.all([cache.refresh(), cache.refresh()]);
  assert.deepEqual(requests, [{}, {}]);
  assert.equal(cache.cache.index.version, "v2");
  const restarted = new ScheduleCache(["572"], opts);
  await restarted.start();
  assert.deepEqual((await restarted.get("572")).departures.map(d => d.clock), ["01:10", "06:10"]);
  assert.equal(requests.length, 2);
  now = Date.parse("2026-12-29T01:10:01+01:00");
  assert.deepEqual((await restarted.get("572")).departures.map(d => d.clock), ["06:10"]);
});

test("an unsuccessful midnight refresh observes backoff and leaves the previous night service available", async t => {
  let now = Date.parse("2026-12-28T23:40:00+01:00");
  let calls = 0;
  const cache = new ScheduleCache(["572"], {
    dir: await tempDir(t), now: () => now, warn() {},
    request: async () => ++calls === 1 ? new Response(await archive()) : new Response(null, { status: 503 })
  });
  await cache.start();
  await cache.pending;
  now += 21 * 60000;
  await cache.refresh();
  assert.equal(calls, 2);
  assert.equal((await cache.get(572)).departures[0].clock, "01:10");
  now += 899999;
  await cache.refresh();
  assert.equal(calls, 2);
  now++;
  await cache.refresh();
  assert.equal(calls, 3);
});

test("a 304 crossing midnight cannot postpone the first check for the new service day", async t => {
  let now = Date.parse("2026-12-28T17:59:59+01:00");
  const requests = [];
  const cache = new ScheduleCache(["572"], {
    dir: await tempDir(t), now: () => now, warn() {},
    request: async (url, { headers }) => {
      requests.push(headers);
      if (requests.length === 1) return new Response(await archive(), { headers: { etag: '"v1"' } });
      if (requests.length === 2) {
        now += 2000;
        return new Response(null, { status: 304 });
      }
      return new Response(null, { status: 503 });
    }
  });
  await cache.start();
  await cache.pending;
  now += 6 * 3600000;
  await cache.refresh();
  await cache.refresh();
  assert.deepEqual(requests, [{}, { "If-None-Match": '"v1"' }, {}]);
  assert.equal((await cache.get(572)).departures[0].clock, "01:10");
});

test("serve the newly installed timetable when realtime results arrive after a feed change", async t => {
  const cache = new ScheduleCache(["572"], {
    dir: await tempDir(t), realtimeCodes: ["572"], now: () => monday,
    request: async () => new Response(await archive())
  });
  await cache.start();
  await cache.pending;
  let finish;
  cache.realtime.get = () => new Promise(resolve => { finish = resolve; });
  const result = cache.get(572, "realtime");
  cache.request = async () => new Response(await archive({ stop_times: fixture.stop_times.replace("05:31", "06:10") }));
  await cache.update();
  finish(new Map([["a", { startDate: "20261228", canceled: true, expiresAt: monday + 60000, routeId: "T" }]]));
  assert.equal((await result).departures[0].clock, "06:10");
});
