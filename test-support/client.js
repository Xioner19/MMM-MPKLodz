const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = readFileSync(path.join(__dirname, "..", "MMM-MPKLodz.js"), "utf8");

// Simulate MagicMirror polling and clock ticks without sleeping or rendering a DOM.
function client(identifier, stopId, options = {}, time = 100000) {
  const timers = new Map();
  let module;
  vm.runInNewContext(source, {
    Module: { register: (name, definition) => { module = definition; } },
    Date: { now: () => time },
    setInterval: (fn, delay) => timers.set(fn, delay) && fn,
    clearInterval: id => timers.delete(id)
  });
  const instance = {
    ...module, identifier, config: { ...module.defaults, stopId, ...options }, renders: 0,
    sendSocketNotification(name, payload) { this.request = payload; },
    updateDom() { this.renders++; },
    translate(key) { return key; },
    advance(ms) {
      time += ms;
      timers.forEach((delay, fn) => { if (delay === 1000) fn(); });
    },
    timers
  };
  instance.start();
  return instance;
}

module.exports = client;
