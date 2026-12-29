const js = require("@eslint/js");
const { defineConfig } = require("eslint/config");
const globals = require("globals");

module.exports = defineConfig([
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: globals.node }
  },
  {
    files: ["MMM-MPKLodz.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser, Module: "readonly" } }
  }
]);
