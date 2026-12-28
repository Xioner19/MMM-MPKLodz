const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fetchBoard, parseBoard, stopNumber } = require("../lib/its");

const observed = Date.parse("2026-12-28T15:13:41Z");
const fixture = readFileSync(path.join(__dirname, "fixtures/2094.xml"), "utf8");

function xml(rows) {
  return `<Schedules><Stop id="572" name="Piotrkowska Centrum">
    <Day type="13"><R nr=" 52 " dir="DW. ŁÓDŹ KALISKA" vt="A">${rows}</R></Day>
  </Stop></Schedules>`;
}

test("ITS public codes are numeric, including zero-padded stop codes", () => {
  for (const id of ["0572", "572", 572]) assert.equal(stopNumber(id), "572");
  for (const id of ["", null, 0, "0", "0000", -1, "572&x=3", {}, ["572"], "abc"]) {
    assert.throws(() => stopNumber(id));
  }
});

test("Monday with Saturday service: filter yesterday's <1min rows before sorting", async () => {
  const board = await parseBoard(fixture, "2094", observed);
  assert.equal(board.stopName, "Piotrkowska Centrum");
  assert.equal(board.tickerMessage, "Opóźnienia linii 3 i 8.");
  assert.deepEqual(board.departures.map(row => row.route), ["11", "3"]);
  assert.deepEqual(board.departures[0], {
    route: "11", direction: "HELENÓWEK", type: "tram", features: "NKBR",
    clock: null, departureAt: observed + 141000
  });
});

test("15:42 is a display time and 380 s is the countdown, including a single route", async () => {
  const now = Date.parse("2026-12-28T14:35:40Z");
  const board = await parseBoard(xml('<S th="15" tm="42" t="15:42" s="380" ts="56520" />'), "0572", now);
  assert.equal(board.departures[0].departureAt, now + 380000);
  assert.equal(board.departures[0].clock, "15:42");
  assert.equal(board.departures[0].route, "52");
  assert.equal(board.departures[0].type, "bus");
});

test("reject invalid seconds, negative timestamps and obsolete service dates", async () => {
  const board = await parseBoard(xml(`
    <S s="-1" t="&lt;1min" /><S s="0" ts="-5" /><S s="1" id="20261227" />
    <S s=""/> <S s="12 min"/> <S t="2 min"/> <S s="100" id="20270101"/>
    <S s="0" ts="58421" id="20261228"/><S s="43" t="&lt;1min" />
  `), "572", observed);
  assert.deepEqual(board.departures.map(d => d.departureAt - observed), [0, 43000]);
});

test("use Warsaw dates for midnight and extended service times", async () => {
  const before = Date.parse("2026-12-28T22:59:50Z");
  const after = Date.parse("2026-12-28T23:00:10Z");
  const rows = '<S s="20" ts="86430" id="20261228"/><S s="30" ts="40" id="20261229"/>';
  for (const now of [before, after]) {
    const board = await parseBoard(xml(rows), "572", now);
    assert.equal(board.departures.length, 2);
  }
  const summer = Date.parse("2026-06-01T22:00:00Z");
  assert.equal((await parseBoard(xml('<S s="30" id="20260602"/>'), "572", summer)).departures.length, 1);
});

test("empty service is valid, an unrelated stop or broken document is not", async () => {
  assert.deepEqual((await parseBoard(xml(""), "572", observed)).departures, []);
  await assert.rejects(parseBoard(fixture, "572", observed));
  await assert.rejects(parseBoard("<Schedules/>", "572", observed));
  await assert.rejects(parseBoard("<Schedules>", "572", observed));
});

test("request the public number over HTTPS and respect the response timestamp", async t => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://rozklady.lodz.pl/Home/GetTimetableReal?busStopNum=572");
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(xml('<S s="30"/>'), { headers: { Date: new Date(observed).toUTCString() } });
  });
  assert.equal((await fetchBoard("0572")).departures[0].departureAt, observed + 30000);
});

test("do not parse an HTTP error page as an empty timetable", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("maintenance", { status: 503 }));
  await assert.rejects(fetchBoard("572"), /503/);
});
