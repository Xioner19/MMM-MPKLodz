const assert = require("node:assert/strict");
const test = require("node:test");
const { coversToday, keepNightService, scheduledBoard } = require("../lib/schedule");

const ms = Date.parse;
const row = (service, seconds) => ({ route: "12", direction: "Stoki", service, seconds, type: "tram" });

function schedule(rows) {
  return {
    start: "20260101", end: "20261231",
    calendar: [{ id: "work", days: "0111110", start: "20260101", end: "20261231" }],
    exceptions: [
      { id: "work", date: "20261228", added: false },
      { id: "holiday", date: "20261228", added: true },
      { id: "night", date: "20261227", added: true }
    ],
    stops: { 572: { name: "Piotrkowska Centrum", rows } }
  };
}

test("use both kinds of calendar exception, even on a regular working day", () => {
  const index = schedule([row("work", 3600), row("holiday", 7200)]);
  const clocks = when => scheduledBoard(index, "572", ms(when)).departures.map(d => d.clock);
  assert.deepEqual(clocks("2026-12-28T00:00:00+01:00"), ["02:00"]);
  assert.deepEqual(clocks("2026-12-29T00:00:00+01:00"), ["01:00"]);
  assert.equal(coversToday(index, ms("2026-12-26T14:00:00Z")), false);
});

test("sort night trips with the new service day, including 31:12 trips and exact boundaries", () => {
  const index = schedule([
    row("night", 31 * 3600 + 720), row("holiday", 1200), row("night", 86400 + 600),
    row("night", 86400 + 599), row("holiday", 13 * 3600)
  ]);
  const now = ms("2026-12-27T23:10:00Z");
  const board = scheduledBoard(index, "572", now);
  assert.equal(board.observedAt, now);
  assert.equal(board.scheduled, true);
  assert.deepEqual(board.departures.map(d => d.clock), ["00:10", "00:20", "07:12"]);
  assert.deepEqual(board.departures.map(d => d.departureAt), [now, now + 600000, now + 422 * 60000]);
  assert.equal(scheduledBoard(index, "572", now + 1).departures[0].clock, "00:20");
});

test("include tomorrow after an evening request and keep valid spillover past the feed end", () => {
  const index = schedule([row("holiday", 86400 + 1800), row("work", 600)]);
  const board = scheduledBoard(index, "572", ms("2026-12-28T22:40:00Z"));
  assert.deepEqual(board.departures.map(d => d.clock), ["00:10", "00:30"]);
  index.end = "20261228";
  assert.deepEqual(scheduledBoard(index, "572", ms("2026-12-28T23:00:00Z")).departures.map(d => d.clock), ["00:30"]);
  assert.equal(scheduledBoard(index, "572", ms("2026-12-28T23:31:00Z")), null);
  assert.equal(scheduledBoard(index, "543", board.observedAt), null);
  assert.equal(scheduledBoard(null, "572", board.observedAt), null);
});

test("measure GTFS times from Warsaw noon minus 12 hours on both DST transitions", () => {
  const index = schedule([row("dst", 2 * 3600 + 1800), row("dst", 3 * 3600 + 1800)]);
  index.exceptions = ["20260329", "20261025"].map(date => ({ date, id: "dst", added: true }));
  const spring = scheduledBoard(index, "572", ms("2026-03-28T23:00:00Z")).departures;
  assert.deepEqual(spring.map(d => d.clock), ["01:30", "03:30"]);
  assert.equal(spring[0].departureAt, ms("2026-03-29T00:30:00Z"));
  const autumn = scheduledBoard(index, "572", ms("2026-10-24T22:00:00Z")).departures;
  assert.deepEqual(autumn.map(d => d.clock), ["02:30", "03:30"]);
  assert.equal(autumn[0].departureAt, ms("2026-10-25T01:30:00Z"));
});

test("do not extrapolate weekly trips past service dates or ignore a removal", () => {
  const index = schedule([row("work", 3600)]);
  index.calendar[0].end = "20261228";
  assert.equal(scheduledBoard(index, "572", ms("2026-12-29T00:00:00+01:00")), null);
  index.exceptions = index.exceptions.filter(e => !e.added);
  assert.equal(coversToday(index, ms("2026-12-28T12:00:00Z")), false);
});

test("a new feed can move 25:10 to 01:10 without duplicating departures or mixing stops", () => {
  const now = ms("2026-12-28T00:01:00+01:00");
  const old = schedule([row("night", 90600), row("night", 94200), row("night", 86340)]);
  const next = schedule([row("holiday", 4200)]);
  next.start = "20261228";
  keepNightService(old, next, now);
  const updated = schedule([row("holiday", 4200)]);
  updated.start = next.start;
  keepNightService(next, updated, now);
  const clocks = data => scheduledBoard(data, "572", now).departures.map(d => d.clock);
  assert.deepEqual(clocks(next), ["01:10", "02:10"]);
  assert.deepEqual(clocks(updated), ["01:10", "02:10"]);
  const changed = schedule([row("holiday", 4200)]);
  changed.start = next.start;
  changed.stops[572].name = "Another platform";
  keepNightService(old, changed, now);
  assert.deepEqual(clocks(changed), ["01:10"]);
});
