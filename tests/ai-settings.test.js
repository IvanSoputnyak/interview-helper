const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { MODEL_CHOICES, loadSettings, saveSettings, validSettings } = require("../lib/ai-settings");
const contract = require("../shared/analysis-contract.json");

const FALLBACK = { model: "fallback-model", reasoningEffort: "low" };

function tempSettingsPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ih-ai-settings-")), "nested", "settings.json");
}

test("a model and effort from the contract lists are accepted", () => {
  assert.deepEqual(validSettings({ model: "gpt-6.1-terra", reasoningEffort: "high" }), {
    model: "gpt-6.1-terra",
    reasoningEffort: "high",
  });
});

test("extra fields are dropped from accepted settings", () => {
  assert.deepEqual(Object.keys(validSettings({ model: "gpt-6-luna", reasoningEffort: "low", extra: 1 })), [
    "model",
    "reasoningEffort",
  ]);
});

test("a model that is not on the list is rejected", () => {
  assert.equal(validSettings({ model: "gpt-4o", reasoningEffort: "low" }), null);
});

test("an effort that is not on the list is rejected", () => {
  assert.equal(validSettings({ model: "gpt-6-luna", reasoningEffort: "extreme" }), null);
});

test("missing settings are rejected", () => {
  assert.equal(validSettings(undefined), null);
});

test("with no saved file the fallback is used", () => {
  assert.deepEqual(loadSettings(tempSettingsPath(), FALLBACK), FALLBACK);
});

test("saved settings are loaded back after a restart", () => {
  const filePath = tempSettingsPath();
  saveSettings(filePath, { model: "gpt-6.2-sol", reasoningEffort: "medium" });
  assert.deepEqual(loadSettings(filePath, FALLBACK), { model: "gpt-6.2-sol", reasoningEffort: "medium" });
});

test("a corrupt settings file falls back instead of crashing the server", () => {
  const filePath = tempSettingsPath();
  saveSettings(filePath, FALLBACK);
  fs.writeFileSync(filePath, "{not json");
  assert.deepEqual(loadSettings(filePath, FALLBACK), FALLBACK);
});

test("a hand-edited file with a model off the list falls back", () => {
  const filePath = tempSettingsPath();
  saveSettings(filePath, { model: "gpt-4o", reasoningEffort: "low" });
  assert.deepEqual(loadSettings(filePath, FALLBACK), FALLBACK);
});

test("the contract's default model is the first choice in the list", () => {
  assert.equal(MODEL_CHOICES[0], contract.defaultModel);
});

test("the contract's default effort is one of the efforts offered", () => {
  assert.ok(contract.reasoningEfforts.includes(contract.defaultReasoningEffort));
});
