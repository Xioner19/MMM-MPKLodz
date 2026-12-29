const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "..", "MMM-MPKLodz.js"), "utf8");

// Record the tags and text emitted by getDom without requiring a browser in CI.
function createElement(tag) {
  return {
    tag, children: [], style: {},
    get firstElementChild() { return this.children[0]; },
    append(...items) { this.children.push(...items); },
    set textContent(value) { this.children = [String(value)]; },
    get textContent() { return this.children.map(node => node.textContent ?? node).join(""); },
    find(name) {
      return [
        ...(this.className === name || this.tag === name ? [this] : []),
        ...this.children.flatMap(node => node.find?.(name) ?? [])
      ];
    }
  };
}

function board(options = {}, environment = {}) {
  let module;
  let now = 100000;
  vm.runInNewContext(source, {
    ...environment,
    Module: { register: (_, definition) => { module = definition; } },
    Date: { now: () => now },
    document: { createElement }
  });
  const first = { route: "8", type: "tram", direction: "CM. ZARZEW", features: "N", departureAt: 101000 };
  const instance = {
    ...module, config: { ...module.defaults, ...options, stopId: 572 },
    stopName: "Piotrkowska Centrum", tickerMessage: "Alert", departures: [],
    board: {
      observedAt: now,
      departures: [
        first,
        { ...first, route: "19", departureAt: 165000 },
        { ...first, features: "KR", departureAt: 345000, clock: "22:11" },
        { ...first, direction: "TEOFILÓW", departureAt: 400000 },
        { ...first, type: "bus", departureAt: 460000 }
      ]
    },
    translate: key => key, updateDom() {},
    tick(ms) { now += ms; this.refreshTimes(); }
  };
  instance.refreshTimes();
  return instance;
}

test("classic is the default with chronological times, stop code and per-trip amenities", () => {
  const view = board().getDom();
  assert.equal(view.find("stop-code")[0].textContent, "0572");
  assert.equal(view.find("mpk-classic").length, 1);
  assert.equal(view.find("thead")[0].children[0].children.length, 4);
  const rows = view.find("tbody")[0];
  assert.deepEqual(rows.find("time").map(t => t.textContent), ["<1 min", "1 min", "22:11", "5 min", "6 min"]);
  assert.equal(rows.find("due").length, 2);
  assert.equal(rows.find("vehicle-notes").length, 5);
  assert.equal(view.find("message")[0].textContent, "Alert");
});

test("group by exact line, destination and vehicle type, retaining each departure's details", () => {
  const view = board({ layout: "grouped", fade: true }).getDom();
  assert.equal(view.find("thead").length, 0);
  assert.equal(view.find("mpk-grouped").length, 1);
  const rows = view.find("tr");
  assert.deepEqual(rows.map(row => row.find("route")[0].textContent), ["8", "19", "8", "8"]);
  const times = rows[0].find("time");
  assert.deepEqual(times.map(t => t.textContent), ["<1 min", "22:11"]);
  assert.equal(times[0].find("due").length, 1);
  assert.equal(times[1].find("due").length, 0);
  assert.equal(times[0].find("fas fa-wheelchair").length, 1);
  assert.equal(times[1].find("fas fa-snowflake").length, 1);
  assert.equal(times[1].find("fas fa-bicycle").length, 1);
  assert.equal(rows[2].find("direction")[0].textContent, "TEOFILÓW");
  assert.equal(rows[3].find("fas fa-bus").length, 1);
  assert.ok(rows[3].style.opacity < 1);
});

test("group only visible departures and re-order groups on expiry without replacing the notice", () => {
  const instance = board({ layout: "grouped", maxEntries: 3 });
  const view = instance.getDom();
  assert.equal(view.find("time").length, 3);
  assert.equal(view.find("tr").length, 2);
  const original = instance.tableBody;
  let replacements = 0;
  original.isConnected = true;
  original.replaceWith = () => { replacements++; };
  instance.tick(500);
  assert.equal(replacements, 0);
  instance.tick(1000);
  assert.equal(replacements, 1);
  const rows = instance.tableBody.find("tr");
  assert.deepEqual(rows.map(row => row.find("route")[0].textContent), ["19", "8", "8"]);
  assert.equal(rows[1].find("time")[0].textContent, "22:11");
  assert.equal(view.find("message")[0].textContent, "Alert");
});

test("both layouts respect hidden amenities, render plain text and clear expired boards", () => {
  for (const layout of ["classic", "grouped"]) {
    const instance = board({ layout, showAmenities: false });
    instance.departures[0].direction = "<b>STOKI</b>";
    const view = instance.getDom();
    assert.equal(view.find("vehicle-notes").length, 0);
    assert.equal(view.find("tbody")[0].find("direction")[0].textContent, "<b>STOKI</b>");
    instance.tick(91000);
    assert.equal(instance.getDom().find("tbody")[0].children.length, 0);
  }
});

test("both layouts blink only imminent times by default, including clock times crossing the threshold", () => {
  for (const layout of ["classic", "grouped"]) {
    const instance = board({ layout });
    const view = instance.getDom();
    assert.ok(view.className.split(" ").includes("mpk-blink"));
    assert.deepEqual(view.find("due").map(t => t.textContent), ["<1 min", "1 min"]);

    instance.tick(65000); // The clock departure is exactly three minutes away.
    assert.deepEqual(instance.getDom().find("due").map(t => t.textContent), ["<1 min"]);
    instance.tick(1000);
    assert.deepEqual(instance.getDom().find("due").map(t => t.textContent), ["22:11"]);
  }
});

test("each board can keep steady red times or disable the entire highlight", () => {
  for (const layout of ["classic", "grouped"]) {
    const steady = board({ layout, blink: false, redThreshold: 0 }).getDom();
    assert.ok(!steady.className.split(" ").includes("mpk-blink"));
    assert.deepEqual(steady.find("due").map(t => t.textContent), ["<1 min"]);
    assert.equal(board({ layout, redThreshold: -1 }).getDom().find("due").length, 0);
  }
});

test("fade is opt-in and follows visible row or group count after expiry", () => {
  for (const layout of ["classic", "grouped"]) {
    for (const options of [{}, { fade: false }, { fade: true, fadePoint: 1 }]) {
      const rows = board({ layout, ...options }).getDom().find("tbody")[0].children;
      assert.ok(rows.every(row => row.style.opacity === undefined));
    }

    const instance = board({ layout, fade: true, fadePoint: 0.25 });
    for (const elapsed of [0, 1500]) {
      instance.tick(elapsed);
      const rows = instance.getDom().find("tbody")[0].children;
      const opacity = rows.map(row => row.style.opacity ?? 1);
      assert.equal(opacity[0], 1);
      assert.equal(opacity[1], 1);
      assert.ok(opacity.at(-1) > 0 && opacity.at(-1) < 0.5);
      assert.ok(opacity.slice(2).every((value, i) => value < opacity[i + 1]));
    }
  }
});

test("scroll only overflowing messages and release the old observer when a notice clears", () => {
  class ResizeObserver {
    constructor(update) { this.update = update; this.targets = []; }
    observe(target) { this.targets.push(target); }
    disconnect() { this.targets = []; }
  }
  const instance = board({}, { ResizeObserver });
  instance.tickerMessage = "ITS <b>test</b>";
  const view = instance.getDom();
  const viewport = view.find("message-viewport")[0];
  const text = viewport.children[0];
  const observer = instance.messageObserver;
  assert.equal(text.textContent, "ITS <b>test</b>");
  assert.deepEqual(observer.targets, [viewport, text]);
  text.style.setProperty = (key, value) => { text.style[key] = value; };
  text.classList = { toggle: (name, value) => { text.className = value ? name : ""; } };
  text.offsetWidth = 540;
  for (const width of [0, 540, 300, 600]) {
    viewport.clientWidth = width;
    observer.update();
    assert.equal(text.className, width === 300 ? "scrolling" : "");
    if (width === 300) assert.equal(text.style["--mpk-shift"], "-240px");
  }
  instance.tickerMessage = "";
  assert.equal(instance.getDom().find("message").length, 0);
  assert.equal(observer.targets.length, 0);
  assert.equal(instance.messageObserver, null);
  const wrapped = board({ scrollMessages: false }, { ResizeObserver }).getDom();
  assert.equal(wrapped.find("message-viewport").length, 0);
  assert.equal(wrapped.find("message")[0].textContent, "Alert");
});
