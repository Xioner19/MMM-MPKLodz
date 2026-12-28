const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function source(file) {
  return readFileSync(path.join(__dirname, "..", file), "utf8");
}

function client(identifier, stopId) {
  const timers = new Map();
  let time = 100000;
  let module;
  vm.runInNewContext(source("MMM-MPKLodz.js"), {
    Module: { register: (name, definition) => { module = definition; } },
    Date: { now: () => time },
    setInterval: (fn, delay) => timers.set(fn, delay) && fn,
    clearInterval: id => timers.delete(id)
  });
  const instance = {
    ...module, identifier, config: { ...module.defaults, stopId }, renders: 0,
    sendSocketNotification(name, payload) { this.request = payload; },
    updateDom() { this.renders++; },
    advance(ms) {
      time += ms;
      timers.forEach((delay, fn) => { if (delay === 1000) fn(); });
    },
    timers
  };
  instance.start();
  return instance;
}

function helper(fetchBoard) {
  const context = {
    module: {},
    require: name => name === "node_helper" ? { create: obj => obj } :
      { ...require("../lib/its"), fetchBoard }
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
  assert.equal(backend.pending.size, 0);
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
