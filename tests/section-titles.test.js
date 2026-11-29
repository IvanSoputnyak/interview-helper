const test = require("node:test");
const assert = require("node:assert/strict");

const { sectionTitle } = require("../public/section-titles");
const contract = require("../shared/analysis-contract.json");

const FOLDED_FIELDS = ["solution"];

test("a coding challenge shows its approach as steps", () => {
  assert.equal(sectionTitle("coding_problem", "solution"), "Steps");
});

test("a code review lists issues", () => {
  assert.equal(sectionTitle("code_review", "solution"), "Issues");
});

test("a type without its own title falls back to the default", () => {
  assert.equal(sectionTitle("code_task", "solution"), "Steps");
});

test("an unknown content type uses the default titles", () => {
  assert.equal(sectionTitle("unknown", "solution"), "Steps");
});

test("every content type in the contract has a title for every folded section", () => {
  const contentTypes = contract.fields.find((field) => field.key === "detectedContentType").enum;
  const missing = contentTypes.flatMap((type) => FOLDED_FIELDS.filter((field) => !sectionTitle(type, field)));
  assert.deepEqual(missing, []);
});
