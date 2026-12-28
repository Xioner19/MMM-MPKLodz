const assert = require("node:assert/strict");
const { setImmediate: yieldLoop } = require("node:timers/promises");
const BoardStore = require("../lib/board-store");
const { importSchedule } = require("../lib/gtfs-import");
const { scheduledBoard } = require("../lib/schedule");
const client = require("../test-support/client");

function sample() {
  const start = "20261228";
  const end = "20270131";
  const rows = Array.from({ length: 480 }, (_, i) => ({
    route: i % 2 ? "12" : "10B", direction: "Test", type: "tram", service: "s", seconds: i * 180
  }));
  return {
    start, end, calendar: [{ id: "s", days: "1111111", start, end }], exceptions: [],
    stops: { 572: { name: "Test", rows } }
  };
}

async function check(path) {
  const index = path ? await importSchedule(path, ["572"]) : sample();
  let now = Date.parse(index.start.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3T10:00:00Z"));
  const options = { updateInterval: 20000, offlineFallback: true };
  const clients = [
    client("all", "0572", options, now),
    client("line", 572, { ...options, lines: ["12"], maxEntries: 3 }, now)
  ];
  let requests = 0;
  let offline = false;
  const store = new BoardStore({
    now: () => now,
    load: async () => {
      requests++;
      if (offline) throw new Error("simulated outage");
      return {
        stopName: "Test", observedAt: now, tickerMessage: "",
        departures: [{ route: "12", departureAt: now + 15000 }, { route: "10B", departureAt: now + 45000 }]
      };
    }
  });

  // One week at the shortest supported interval. Both clients use the same
  // public stop, with different filters and repeated suspend/resume cycles.
  const cycles = 86400 / 20;
  const heap = [];
  let fallbacks = 0;
  for (let i = 0; i < 7 * cycles; i++) {
    offline = i % 30 >= 25;
    for (const board of clients) {
      if (i % 180 === 0) {
        board.suspend();
        assert.equal(board.timers.size, 0);
        board.resume();
      } else board.timer();
      assert.equal(board.timers.size, 2);
    }
    const replies = await Promise.allSettled(clients.map(b => store.get(b.request.stopId)));
    assert.equal(store.pending.size, 0);
    assert.ok(store.cache.size <= 1);
    const timetable = offline && scheduledBoard(index, "572", now);
    if (timetable) fallbacks++;
    for (const [j, board] of clients.entries()) {
      const result = replies[j];
      assert.equal(result.status, offline ? "rejected" : "fulfilled");
      const data = offline ? timetable : result.value;
      board.socketNotificationReceived(data ? "DEPARTURES" : "DEPARTURES_ERROR",
        { ...board.request, ...(data || { message: "simulated outage" }) });
      assert.ok(board.departures.length <= board.config.maxEntries);
    }
    assert.ok(clients[1].departures.every(d => d.route === "12"));
    for (let second = 0; second < 20; second++) {
      now += 1000;
      for (const board of clients) board.advance(1000);
    }
    for (const board of clients) assert.ok(board.departures.every(d => d.departureAt >= now));
    if (i % 180 === 0) await yieldLoop();
    if ((i + 1) % cycles === 0) {
      await yieldLoop();
      global.gc();
      heap.push(Number((process.memoryUsage().heapUsed / 1048576).toFixed(2)));
    }
  }
  for (const board of clients) {
    board.suspend();
    assert.equal(board.timers.size, 0);
  }
  assert.equal(requests, 7 * cycles);
  assert.ok(fallbacks > 0);
  console.log(`Simulated 7 days, ${requests} shared requests, ${fallbacks} timetable cycles, 0 pending, 0 timers`);
  console.log("Daily heap after GC (MiB)", heap.join(", "));
}

check(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
