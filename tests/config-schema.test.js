const assert = require("node:assert/strict");
const test = require("node:test");
const Ajv2020 = require("ajv/dist/2020");
const schema = require("../config.schema.json");
const { stopNumber } = require("../lib/its");
const client = require("../test-support/client");

const validate = new Ajv2020({ strict: true, allowUnionTypes: true }).compile(schema);

test("the editor describes every module option with its runtime default", () => {
  const defaults = structuredClone(client("schema", "572").defaults);
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(defaults).sort());
  for (const [key, option] of Object.entries(schema.properties)) {
    assert.deepEqual(option.default, defaults[key], key);
    assert.ok(option.type, key);
    assert.match(option.description, /\S/, key);
  }
  assert.ok(validate({}));
  assert.ok(validate(defaults));
  assert.ok(!validate({ module: "MMM-MPKLodz", config: defaults }));
});

test("the schema agrees with ITS on numeric and padded public stop numbers", () => {
  for (const stopId of [1, "0001", "0572", "572", 572, 9999, "9999", 0, "0", "0000",
    -1, 1.5, 10000, "00572", "", " 572", "572A", null, true, [572]]) {
    const accepted = validate({ stopId });
    if (accepted) assert.doesNotThrow(() => stopNumber(stopId));
    else assert.throws(() => stopNumber(stopId), /Invalid ITS stop number/);
  }
});

test("editors can offer all layouts and fallback modes without converting booleans to strings", () => {
  assert.deepEqual(schema.properties.layout.enum, ["classic", "grouped"]);
  assert.deepEqual(schema.properties.offlineFallback.enum, [false, true, "realtime"]);
  for (const layout of ["classic", "grouped"]) {
    for (const offlineFallback of [false, true, "realtime"]) {
      assert.ok(validate({ layout, offlineFallback, lines: ["10B", 12], directions: ["Olechów"] }));
    }
  }
});

test("the schema accepts boundary settings and rejects invalid values and misspelled keys", () => {
  assert.ok(validate({ updateInterval: 20000, maxEntries: 1, redThreshold: -1, fadePoint: 0 }));
  assert.ok(validate({ updateInterval: 60000, fadePoint: 1, blink: false, redThreshold: 0 }));
  for (const config of [
    { layout: "compact" }, { offlineFallback: "true" }, { offlineFallback: "false" },
    { lines: "10B" }, { lines: [" "] }, { lines: [1.5] }, { lines: [false] },
    { directions: [""] }, { directions: ["   "] }, { directions: [12] },
    { updateInterval: 19999 }, { updateInterval: 60001 }, { updateInterval: 30000.5 },
    { updateInterval: "30000" }, { maxEntries: 0 }, { maxEntries: 1.5 },
    { fadePoint: -0.1 }, { fadePoint: 1.1 }, { redThreshold: -2 }, { redThreshold: 0.5 },
    { fade: "false" }, { blink: 1 }, { scrollMessages: null }, { showAmenities: 0 },
    { stopID: "572" }
  ]) {
    assert.equal(validate(config), false, JSON.stringify(config));
  }
});
