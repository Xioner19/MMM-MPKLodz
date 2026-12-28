const assert = require("node:assert/strict");
const test = require("node:test");
const { decodeFeed, fetchFeed, predictions, RealtimeStore } = require("../lib/realtime");
const { scheduledBoard } = require("../lib/schedule");

// Synthetic messages encoded independently with google.transit.gtfs_realtime_pb2.
const samples = {
  trip_updates: "CgsKAzIuMBjIy8fZBhI6Cgt0cmlwX3VwZGF0ZRorCgYKAWEqAVQSEwgBEgsI4v//////////ASICMzQaBgoEY2FyMSDFy8fZBg==",
  vehicle_positions: "CgsKAzIuMBjIy8fZBhInCgd2ZWhpY2xlIhwKBgoBYSoBVBgBKMXLx9kGOgIzNEIGCgRjYXIx",
  alerts: "CgsKAzIuMBjIy8fZBhITCgVhbGVydCoKUggKBgoEdGVzdA=="
};
const fixture = name => Buffer.from(samples[name], "base64");
const now = Date.parse("2026-12-28T05:30:00+01:00");

function reports(edit = () => {}) {
  const u = decodeFeed(fixture("trip_updates"));
  const v = decodeFeed(fixture("vehicle_positions"));
  const update = u.entity[0].tripUpdate;
  edit(update, v.entity[0].vehicle, update.stopTimeUpdate[0], u, v);
  return predictions(u, v, now);
}

function index() {
  const row = { tripId: "a", sequence: 2, seconds: 19860, service: "s", route: "10B", direction: "Olechów" };
  return {
    calendar: [{ id: "s", days: "1111111", start: "20261201", end: "20261231" }],
    exceptions: [], start: "20261201", end: "20261231",
    stops: { 572: { name: "Piotrkowska Centrum", id: "543", rows: [row] } },
    traces: { a: { routeId: "T", origin: 19800, pattern: 0 } },
    patterns: [{ 1: ["34", 0], 2: ["543", 60], 3: ["572", 120] }]
  };
}

test("independent protobufs preserve signed delay, vehicle fields and alert presence", () => {
  const items = reports();
  assert.equal(items.size, 1);
  assert.deepEqual(items.get("a"), {
    delay: -30, sequence: 1, stopId: "34", routeId: "T", startDate: undefined,
    measuredAt: now / 1000 - 3, expiresAt: now + 87000
  });
  assert.ok(decodeFeed(fixture("alerts")).entity[0].alert);
  assert.throws(() => decodeFeed(Buffer.from("<html>error</html>")));
});

test("reject stale, future, mismatched and ambiguous reports", () => {
  for (const edit of [
    u => u.timestamp -= 87,
    (u, v) => v.timestamp += 9,
    (u, v) => v.vehicle.id = "other",
    (u, v) => v.trip.tripId = "other",
    (u, v) => v.trip.routeId = "other",
    (u, v) => v.currentStopSequence++,
    (u, v) => v.stopId = "543",
    (u, v, p) => p.scheduleRelationship = 2,
    (u, v, p) => delete p.arrival.delay,
    (u, v, p) => p.arrival.time = now / 1000,
    (u, v, p) => u.stopTimeUpdate.push({ ...p, arrival: { delay: 31 } }),
    (u, v, p, feed) => feed.header.timestamp -= 90,
    (u, v, p, feed) => feed.entity.push(feed.entity[0]),
    (u, v, p, feed, positions) => positions.entity.push(positions.entity[0])
  ]) assert.equal(reports(edit).size, 0, String(edit));
});

test("identical duplicates produce one estimate and explicit zero is a valid observation", () => {
  const items = reports((u, v, p) => {
    p.arrival.delay = 0;
    u.stopTimeUpdate.push(p);
  });
  const result = scheduledBoard(index(), "572", now, items);
  assert.equal(result.departures.length, 1);
  assert.equal(result.departures[0].clock, null);
  assert.equal(result.departures[0].departureAt, now + 60000);
});

test("propagate a confirmed delay before filtering and sorting, retain planned clock labels", () => {
  const timetable = index();
  const rows = timetable.stops[572].rows;
  rows.push({ ...rows[0], tripId: "b", seconds: 19850 });
  const early = scheduledBoard(timetable, "572", now, reports());
  assert.deepEqual(early.departures.map(row => row.clock), [null, "05:30"]);
  assert.equal(early.departures[0].departureAt, now + 30000);
  assert.equal(early.departures[0].scheduledAt, now + 60000);
  assert.equal(early.departures[0].scheduledClock, "05:31");
  const late = reports((u, v, p) => p.arrival.delay = 120);
  const delayed = scheduledBoard(timetable, "572", now + 70000, late);
  assert.equal(delayed.departures[0].departureAt, now + 180000);
  assert.equal(delayed.departures[0].clock, null);
  assert.equal(scheduledBoard(timetable, "572", now + 87000, late), null);
});

test("only project onto the active, matching path and service day, even near midnight", () => {
  for (const edit of [
    data => data.traces.a.routeId = "other",
    data => data.patterns[0][1][0] = "999",
    data => data.patterns[0][2][0] = "572",
    data => data.traces.a.origin += 3600,
    data => delete data.traces
  ]) {
    const data = index();
    edit(data);
    assert.equal(scheduledBoard(data, "572", now, reports()).departures[0].clock, "05:31");
  }
  const dated = reports(u => u.trip.startDate = "20261227");
  const timetable = index();
  assert.equal(scheduledBoard(timetable, "572", now, dated).departures[0].clock, "05:31");
  timetable.traces.a.origin += 86400;
  timetable.stops[572].rows[0].seconds += 86400;
  assert.equal(scheduledBoard(timetable, "572", now, dated).departures[0].departureAt, now + 30000);
  const undated = reports();
  assert.equal(scheduledBoard(timetable, "572", now, undated).departures[0].departureAt, now + 30000);
});

test("omit passed stops and dated cancellations or skips, leave other trips alone", () => {
  const passed = reports((u, v, p) => {
    p.stopSequence = v.currentStopSequence = 3;
    p.stopId = v.stopId = "572";
  });
  assert.deepEqual(scheduledBoard(index(), "572", now, passed).departures, []);
  const canceled = reports(u => {
    u.trip.startDate = "20261228";
    u.trip.scheduleRelationship = 3;
  });
  assert.deepEqual(scheduledBoard(index(), "572", now, canceled).departures, []);
  const skipped = reports((u, v, p) => {
    u.trip.startDate = "20261228";
    p.scheduleRelationship = 1;
    p.stopId = "543";
    p.stopSequence = 2;
  });
  assert.deepEqual(scheduledBoard(index(), "572", now, skipped).departures, []);
  skipped.get("a").skipped[0].stopId = "other";
  assert.equal(scheduledBoard(index(), "572", now, skipped).departures[0].clock, "05:31");
  assert.equal(reports(u => u.trip.scheduleRelationship = 3).size, 0);
});

test("concurrent boards share both city snapshots and respect Retry-After on failure", async () => {
  let time = now;
  const calls = [];
  const store = new RealtimeStore({
    request: async url => {
      calls.push(url);
      if (time > now) return new Response(null, { status: 429, headers: { "Retry-After": "100" } });
      const name = url.split("/").pop().split(".")[0];
      return new Response(fixture(name));
    },
    now: () => time, warn() {}
  });
  const [a, b] = await Promise.all([store.get(), store.get()]);
  assert.equal(a, b);
  assert.equal(a.size, 1);
  time += 14000;
  assert.equal(await store.get(), a);
  assert.equal(calls.length, 2);
  time += 2000;
  assert.equal(await store.get(), null);
  assert.equal(calls.length, 4);
  time += 99000;
  assert.equal(await store.get(), null);
  assert.equal(calls.length, 4);
});

test("reject oversized, stale or differential data and fail closed on a broken position feed", async () => {
  await assert.rejects(fetchFeed("trip_updates", { request: async () => new Response(Buffer.alloc(1048577)) }), /too large/);
  await assert.rejects(fetchFeed("trip_updates", {
    request: async () => new Response(fixture("trip_updates")), now: () => now + 90000
  }), /Stale/);
  // Insert header field 2 (incrementality = DIFFERENTIAL).
  const full = fixture("trip_updates");
  const diff = Buffer.concat([Buffer.from([10, 13, 16, 1]), full.subarray(2)]);
  assert.throws(() => decodeFeed(diff), /complete/);
  const store = new RealtimeStore({
    request: async url => new Response(url.includes("positions") ? "broken" : fixture("trip_updates")),
    now: () => now, warn() {}
  });
  assert.equal(await store.get(), null);
});

test("do not combine declared feed versions with one another or a different ZIP", () => {
  const versions = reports((u, v, p, a, b) => {
    a.header.feedVersion = "1";
    b.header.feedVersion = "2";
  });
  assert.equal(versions.size, 0);
  const items = reports((u, v, p, a) => a.header.feedVersion = "3");
  const timetable = index();
  assert.equal(scheduledBoard(timetable, "572", now, items).departures[0].clock, "05:31");
  timetable.version = "3";
  assert.equal(scheduledBoard(timetable, "572", now, items).departures[0].clock, null);
});
