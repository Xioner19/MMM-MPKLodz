const assert = require("node:assert/strict");
const { createWriteStream } = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { ZipFile } = require("yazl");
const { importSchedule } = require("../lib/gtfs-import");

const codes = ["423", "572", "1369", "1370", "2094"];

// Keep CI independent of the city server and use a repeatable input size.
async function generate(path) {
  const zip = new ZipFile();
  const add = (name, value) => zip.addBuffer(Buffer.from(value + "\n"), name + ".txt");
  add("agency", "agency_timezone\nEurope/Warsaw");
  add("feed_info", "feed_start_date,feed_end_date\n20261227,20271231");
  add("calendar_dates", "service_id,date,exception_type\nA,20261228,1");
  add("routes", "route_id,route_short_name,route_type\nR,10B,0");
  const stops = Array.from({ length: 2400 }, (_, i) => `s${i + 1},${i + 1},Platform ${i + 1}`);
  add("stops", "stop_id,stop_code,stop_name\n" + stops.join("\n"));
  function* trips() {
    yield "trip_id,route_id,service_id,trip_headsign\n";
    for (let i = 0; i < 50000; i++) yield `11578_${i},R,A,OLECHÓW\n`;
  }
  function* times() {
    yield "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign,pickup_type,drop_off_type,shape_dist_traveled,timepoint\n";
    for (let i = 0; i < 50000; i++) {
      let block = "";
      for (let j = 0; j < 28; j++) {
        const id = (i * 28 + j) % stops.length + 1;
        const time = `06:${String(j).padStart(2, "0")}:00`;
        block += `11578_${i},${time},${time},s${id},${j + 1},,0,0,,1\n`;
      }
      yield block;
    }
  }
  zip.addReadStream(Readable.from(trips()), "trips.txt");
  zip.addReadStream(Readable.from(times()), "stop_times.txt");
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(path));
}

async function check(path, realtime) {
  const dir = await mkdtemp(join(tmpdir(), "gtfs-check-"));
  try {
    const source = path || join(dir, "sample.zip");
    if (!path) await generate(source);
    const start = performance.now();
    const index = await importSchedule(source, codes, realtime ? codes : []);
    const elapsed = Math.round(performance.now() - start);
    if (!path) {
      assert.equal(index.stopTimeCount, 1400000);
      if (realtime) assert.ok(index.patterns.length && Object.keys(index.traces).length);
      for (const code of codes) assert.ok(index.stops[code].rows.length > 450);
    }
    const bytes = Buffer.byteLength(JSON.stringify(index));
    const peak = Math.round(process.resourceUsage().maxRSS / 1024);
    console.log(`GTFS (${path ? "local" : "synthetic"}, ${process.arch}): ${index.stopTimeCount} stop times, ` +
      `${elapsed} ms import, ${bytes} bytes indexed, ${peak} MiB peak process RSS`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
check(args.find(arg => arg !== "--realtime"), args.includes("--realtime")).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
