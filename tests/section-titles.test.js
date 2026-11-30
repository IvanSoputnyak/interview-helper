const test = require("node:test");
const assert = require("node:assert/strict");

const { approachTitle } = require("../public/section-titles");
const contract = require("../shared/analysis-contract.json");

test("a coding challenge shows its approach as steps", () => {
  assert.equal(approachTitle("coding_problem"), "Steps");
});

test("a code review lists issues", () => {
  assert.equal(approachTitle("code_review"), "Issues");
});

test("an unknown content type uses the default title", () => {
  assert.equal(approachTitle("unknown"), "Steps");
});

test("every content type in the contract has a title", () => {
  const contentTypes = contract.fields.find((field) => field.key === "detectedContentType").enum;
  assert.deepEqual(contentTypes.filter((type) => !approachTitle(type)), []);
});
