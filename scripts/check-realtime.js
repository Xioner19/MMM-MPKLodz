const { fetchFeed, predictions } = require("../lib/realtime");

// Run manually. The offline test suite and CI never contact transport services.
async function check() {
  const sources = ["trip_updates", "vehicle_positions", "alerts"];
  const results = await Promise.allSettled(sources.map(name => fetchFeed(name, { timeoutMs: 12000 })));
  const fields = ["tripUpdate", "vehicle", "alert"];
  const now = Date.now();
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") {
      console.error(sources[i], result.reason.message);
      process.exitCode = 1;
      continue;
    }
    const { header, entity } = result.value;
    const count = entity.filter(item => !item.isDeleted && item[fields[i]]).length;
    console.log(`${sources[i]}: ${count} entities, snapshot age ${Math.round(now / 1000 - header.timestamp)} s`);
  }
  if (results[0].value && results[1].value) {
    const matches = predictions(results[0].value, results[1].value, now);
    const count = [...matches.values()].filter(item => item.delay !== undefined).length;
    console.log(`Matched trip and vehicle reports before checking the local timetable: ${count}`);
  }
}

check().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
