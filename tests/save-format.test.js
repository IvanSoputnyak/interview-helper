const test = require("node:test");
const assert = require("node:assert/strict");

const { saveResultText, savedExplainedText } = require("../public/save-format");

test("a first save with an explanation already says Saved", () => {
  assert.equal(saveResultText({ updated: false, explaining: false }), "Saved.");
});

test("saving again with an explanation already says the copy was updated", () => {
  assert.equal(saveResultText({ updated: true, explaining: false }), "Saved copy updated.");
});

test("a first save without an explanation says it is adding one", () => {
  assert.equal(saveResultText({ updated: false, explaining: true }), "Saved. Adding the explanation…");
});

test("saving again without an explanation says the copy was updated and it is adding one", () => {
  assert.equal(saveResultText({ updated: true, explaining: true }), "Saved copy updated. Adding the explanation…");
});

test("an explanation added after saving says the task was saved with it", () => {
  assert.equal(savedExplainedText({ explained: true }), "Saved with the explanation.");
});

test("an explanation that failed says the task is saved and why the explanation is missing", () => {
  assert.equal(savedExplainedText({ explained: false, error: "Rate limit" }), "Saved, but the explanation failed: Rate limit");
});
