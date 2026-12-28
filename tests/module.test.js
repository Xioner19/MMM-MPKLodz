const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const BoardStore = require("../lib/board-store");
const client = require("../test-support/client");

function source(file) {
  return readFileSync(path.join(__dirname, "..", file), "utf8");
}

function helper(fetchBoard) {
  const context = {
    module: {},
    Date: { now: () => 100000 },
    require: name => {
      if (name === "node_helper") return { create: obj => obj };
      if (name === "./lib/schedule-cache") return require("../lib/schedule-cache");
      assert.equal(name, "./lib/board-store");
      return class extends BoardStore {
        constructor() { super({ load: fetchBoard, now: () => 100000 }); }
      };
    }
  };
  vm.runInNewContext(source("node_helper.js"), context);
  const instance = context.module.exports;
  instance.start();
  return instance;
}

function board(name) {
  return {
    stopName: name, tickerMessage: "Alert", observedAt: 100000,
    departures: [
      { departureAt: 161000, route: "12" },
      { departureAt: 480000, route: "52", clock: "15:42" }
    ]
  };
}

test("broadcasts to two different stops cannot overwrite the other instance", async () => {
  const a = client("a", "0572");
  const b = client("b", 1370);
  const backend = helper(async id => board(id === "572" ? "Piotrkowska Centrum" : "Retkinia"));
  backend.sendSocketNotification = (name, data) => {
    for (const instance of [a, b]) instance.socketNotificationReceived(name, data);
  };
  await Promise.all([a, b].map(m => backend.socketNotificationReceived("GET_DEPARTURES", m.request)));
  assert.equal(a.stopName, "Piotrkowska Centrum");
  assert.equal(b.stopName, "Retkinia");
  a.config.stopId = "invalid";
  a.fetchDepartures();
  await backend.socketNotificationReceived("GET_DEPARTURES", a.request);
  assert.match(a.tickerMessage, /Invalid ITS/);
  assert.equal(b.tickerMessage, "Alert");
});

test("simultaneous requests share a fetch, and a failure can be retried", async () => {
  let calls = 0;
  const responses = [];
  const backend = helper(async () => {
    if (++calls === 1) throw new Error("offline");
    return board("Piotrkowska Centrum");
  });
  backend.sendSocketNotification = (name, data) => responses.push([name, data.instanceId]);
  const send = (instanceId, stopId) => backend.socketNotificationReceived("GET_DEPARTURES", {
    instanceId, stopId, requestId: "one"
  });
  await Promise.all([send("a", "0572"), send("b", 572)]);
  assert.equal(calls, 1);
  assert.deepEqual(responses, [["DEPARTURES_ERROR", "a"], ["DEPARTURES_ERROR", "b"]]);
  await send("a", "572");
  assert.equal(calls, 2);
  assert.equal(responses.at(-1)[0], "DEPARTURES");
  assert.equal(backend.boards.pending.size, 0);
});

test("ignore old requests and stop all timers while suspended", () => {
  const a = client("a", 572);
  const old = a.request;
  a.fetchDepartures();
  a.socketNotificationReceived("DEPARTURES", { ...old, ...board("old") });
  assert.equal(a.renders, 0);
  a.suspend();
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("hidden") });
  assert.equal(a.renders, 0);
  assert.equal(a.timers.size, 0);
  a.resume();
  a.resume();
  assert.equal(a.timers.size, 2);
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("new") });
  assert.equal(a.stopName, "new");
});

test("tick locally, promote the next row after expiry and preserve clock labels", () => {
  const a = client("a", 572);
  a.config.maxEntries = 1;
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("stop") });
  assert.equal(a.departures[0].time, "1 min");
  a.advance(1000);
  assert.equal(a.renders, 1);
  a.advance(1000);
  assert.equal(a.departures[0].time, "<1min");
  a.advance(60000);
  assert.equal(a.departures.length, 1);
  assert.equal(a.departures[0].time, "15:42");
  assert.equal(a.departures[0].minutes, 5);
});

test("keep only a recent board on failure, expire it, then recover", () => {
  const a = client("a", 572);
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("stop") });
  a.advance(60000);
  a.fetchDepartures();
  a.socketNotificationReceived("DEPARTURES_ERROR", { ...a.request, message: "timeout" });
  assert.equal(a.departures.length, 2);
  assert.match(a.tickerMessage, /timeout/);
  a.advance(31000);
  assert.equal(a.departures.length, 0);
  a.fetchDepartures();
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("back"), observedAt: 191000 });
  assert.equal(a.stopName, "back");
  assert.equal(a.tickerMessage, "Alert");
  assert.equal(a.departures.length, 1);
});

test("filter complete lines and directions before the row limit and local countdown", () => {
  const a = client("a", "1370", {
    lines: [" 10b ", 14], directions: [" Olechow ", "Dw.  Lodz Dabrowa"], maxEntries: 1
  });
  const payload = {
    ...a.request, ...board("Retkinia"),
    departures: [
      { route: "10A", direction: "OLECHÓW", departureAt: 101000 },
      { route: "10B", direction: "OLECHÓW ZAJEZDNIA", departureAt: 102000 },
      { route: "10B", direction: "OLECHÓW", departureAt: 103000 },
      { route: "14", direction: "DW. ŁÓDŹ DĄBROWA", departureAt: 114000 }
    ]
  };
  a.socketNotificationReceived("DEPARTURES", payload);
  assert.equal(payload.departures.length, 4);
  assert.equal(a.departures.length, 1);
  assert.equal(a.departures[0].route, "10B");
  a.advance(4000);
  assert.equal(a.departures[0].route, "14");
  assert.equal(a.departures[0].direction, "DW. ŁÓDŹ DĄBROWA");
});

test("separate filters can reuse a single cached board with independent timers", async () => {
  const a = client("a", "0572", { lines: [12], updateInterval: 20000 });
  const b = client("b", 572, { lines: ["52"], updateInterval: 30000 });
  const c = client("c", 572, { directions: ["Stoki"] });
  let calls = 0;
  const backend = helper(async () => { calls++; return board("Piotrkowska Centrum"); });
  backend.sendSocketNotification = (name, data) => {
    for (const instance of [a, b, c]) instance.socketNotificationReceived(name, data);
  };
  for (const instance of [a, b, c]) {
    await backend.socketNotificationReceived("GET_DEPARTURES", instance.request);
  }
  assert.equal(calls, 1);
  assert.deepEqual(Array.from(a.departures, row => row.route), ["12"]);
  assert.deepEqual(Array.from(b.departures, row => row.route), ["52"]);
  assert.equal(c.departures.length, 0);
  assert.equal(c.tickerMessage, "Alert");
  assert.equal(a.timers.get(a.timer), 20000);
  assert.equal(b.timers.get(b.timer), 30000);
  assert.equal(c.timers.get(c.timer), 60000);
  a.suspend();
  a.resume();
  assert.equal(a.timers.get(a.timer), 20000);
});

test("invalid options cannot start an uncontrolled timer or broaden a filter", () => {
  for (const options of [
    { lines: "10B" }, { lines: [false] }, { directions: [1] }, { directions: ["  "] },
    { updateInterval: 0 }, { updateInterval: 61000 }, { updateInterval: "30000" }
  ]) {
    const instance = client("a", 572, options);
    instance.resume();
    assert.match(instance.tickerMessage, /^Error:/);
    assert.equal(instance.request, undefined);
    assert.equal(instance.timers.size, 0);
  }
});

test("refresh changed rows without restarting a long message on a short interval", () => {
  const instance = client("a", "572", { updateInterval: 20000 });
  const reply = data => instance.socketNotificationReceived("DEPARTURES", { ...instance.request, ...data });
  reply(board("stop"));
  const body = { isConnected: true, replaceWith(replacement) { this.replacement = replacement; } };
  instance.tableBody = body;
  instance.createTableBody = () => ({ route: instance.departures[0].route });
  instance.fetchDepartures();
  const changed = board("stop");
  changed.departures[0].route = "10B";
  reply(changed);
  assert.equal(body.replacement.route, "10B");
  assert.equal(instance.renders, 1);
  instance.fetchDepartures();
  reply({ ...changed, tickerMessage: "New alert" });
  assert.equal(instance.renders, 2);
});

test("fallback is per instance, filters scheduled rows and returns to live automatically", async () => {
  let offline = true;
  const backend = helper(async () => {
    if (offline) throw new Error("offline");
    return board("live");
  });
  const a = client("a", "0572", { offlineFallback: true, lines: ["52"], maxEntries: 1 });
  const b = client("b", 572);
  backend.schedules = { refresh() {}, get: () => ({ ...board("schedule"), scheduled: true }) };
  backend.sendSocketNotification = (name, data) => {
    for (const instance of [a, b]) instance.socketNotificationReceived(name, data);
  };
  const send = m => backend.socketNotificationReceived("GET_DEPARTURES", m.request);
  await Promise.all([send(a), send(b)]);
  assert.equal(b.tickerMessage, "Error: offline");
  assert.equal(a.stopName, "schedule");
  assert.equal(a.tickerMessage, "SCHEDULE_ONLY");
  assert.equal(a.departures[0].time, "15:42");
  offline = false;
  a.fetchDepartures();
  await send(a);
  assert.equal(a.tickerMessage, "Alert");
  assert.equal(a.stopName, "live");
});

test("never fill empty live boards with guesses, but reject a stale ITS response", async () => {
  let reads = 0;
  const backend = helper(async id => ({ ...board(id), departures: [], observedAt: id === "572" ? 100000 : 1000 }));
  backend.schedules = { refresh() {}, get() { reads++; return { scheduled: true }; } };
  const request = { stopId: "572", offlineFallback: true };
  const result = await backend.departures(request);
  assert.deepEqual(result.departures, []);
  assert.equal(reads, 0);
  assert.equal((await backend.departures({ ...request, stopId: "1370" })).scheduled, true);
  assert.equal(reads, 1);
});

test("a timetable cannot remain visible without its scheduled label", () => {
  const a = client("a", 572, { offlineFallback: true });
  const show = () => a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("stop"), scheduled: true });
  show();
  a.fetchDepartures();
  a.socketNotificationReceived("DEPARTURES_ERROR", { ...a.request, message: "offline" });
  assert.equal(a.departures.length, 0);
  assert.equal(a.tickerMessage, "Error: offline");
  a.fetchDepartures();
  show();
  a.advance(91000);
  assert.equal(a.tickerMessage, "");
  assert.equal(a.departures.length, 0);
});

test("realtime is only requested after live failure and expired predictions stop counting down", async () => {
  const a = client("a", "572", { offlineFallback: "realtime" });
  const result = board("stop");
  result.scheduled = true;
  result.departures[0].predictionExpiresAt = 110000;
  const modes = [];
  const backend = helper(async id => {
    if (id === "572") throw new Error("offline");
    return board("live");
  });
  backend.schedules = { refresh() {}, get(id, mode) { modes.push(mode); return result; } };
  backend.sendSocketNotification = (name, data) => a.socketNotificationReceived(name, data);
  await backend.socketNotificationReceived("GET_DEPARTURES", a.request);
  assert.deepEqual(modes, ["realtime"]);
  assert.equal(a.departures[0].time, "1 min");
  assert.equal(a.tickerMessage, "GTFS_PREDICTIONS");
  a.advance(10000);
  assert.equal(a.tickerMessage, "SCHEDULE_ONLY");
  assert.equal(a.departures.length, 1);
  assert.equal(a.departures[0].time, "15:42");
  a.config.stopId = "573";
  a.fetchDepartures();
  await backend.socketNotificationReceived("GET_DEPARTURES", a.request);
  assert.equal(a.tickerMessage, "Alert");
  assert.deepEqual(modes, ["realtime"]);
});

test("a filtered board with no matching predictions keeps the scheduled notice", () => {
  const a = client("a", "572", { lines: ["52"], offlineFallback: "realtime" });
  const data = board("stop");
  data.departures[0].predictionExpiresAt = 110000;
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...data, scheduled: true });
  assert.equal(a.tickerMessage, "SCHEDULE_ONLY");
  assert.equal(a.departures[0].time, "15:42");
});

test("reinsert the scheduled time in order after the last visible prediction expires", () => {
  const a = client("a", "572", { maxEntries: 1, offlineFallback: "realtime" });
  const first = {
    route: "12", departureAt: 130000, scheduledAt: 280000, scheduledClock: "12:03", predictionExpiresAt: 105000
  };
  a.socketNotificationReceived("DEPARTURES", {
    ...a.request, ...board("stop"), scheduled: true,
    departures: [first, { route: "52", departureAt: 140000, clock: "12:01" }]
  });
  assert.equal(a.departures[0].route, "12");
  assert.equal(a.tickerMessage, "GTFS_PREDICTIONS");
  a.advance(5000);
  assert.equal(a.departures[0].route, "52");
  assert.equal(a.tickerMessage, "SCHEDULE_ONLY");
  a.advance(36000);
  assert.equal(a.departures[0].time, "12:03");
  assert.equal(first.departureAt, 130000);
});

test("an expired estimate cannot bring back an already departed vehicle or past timetable row", () => {
  const a = client("a", 572);
  a.socketNotificationReceived("DEPARTURES", {
    ...a.request, ...board("stop"), scheduled: true,
    departures: [
      { route: "12", departureAt: 101000, scheduledAt: 140000, scheduledClock: "12:03", predictionExpiresAt: 104000 },
      { route: "14", departureAt: 140000, scheduledAt: 99000, scheduledClock: "12:01", predictionExpiresAt: 104000 }
    ]
  });
  a.advance(2000);
  assert.equal(a.departures.length, 1);
  a.advance(2000);
  assert.equal(a.departures.length, 0);
});

test("clear a frozen board on resume after a large clock correction", () => {
  const a = client("a", 572);
  a.socketNotificationReceived("DEPARTURES", { ...a.request, ...board("stop") });
  a.suspend();
  a.advance(-3600000);
  a.resume();
  assert.equal(a.board, null);
  assert.equal(a.departures.length, 0);
  assert.equal(a.timers.size, 2);
});
