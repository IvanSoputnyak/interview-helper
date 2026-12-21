const test = require("node:test");
const assert = require("node:assert/strict");

const { DESIGN_KIND, SECTIONS, designAsText, designSections, improveLabel } = require("../public/design-format");
const contract = require("../shared/analysis-contract.json");

const fullAnswer = {
  seen: "Client → App → DB",
  summary: "Good start; one DB is a single point of failure",
  addNext: "1. Cache between App and DB",
  issues: "DB: only one copy",
  stillToDo: "✓ main flow\n✗ numbers: no traffic estimate",
  fullDesign: "Client → LB → App → Cache → DB",
  followUps: "What if the cache fails? → Read from the DB",
  question: "Design a URL shortener",
};

test("every shown section is a design field of the contract, and only the task is left out", () => {
  const designKeys = contract.systemDesign.fields.map((field) => field.key);
  assert.deepEqual(
    designKeys.filter((key) => !SECTIONS.some((section) => section.key === key)),
    ["question"],
  );
});

test("sections come in display order, I see first and follow-ups last", () => {
  assert.deepEqual(
    designSections(fullAnswer).map((section) => section.title),
    ["I see", "Verdict", "Add next", "Issues", "Still to do", "Full design", "Likely follow-ups"],
  );
});

test("only the full design and the follow-ups start folded", () => {
  const folded = designSections(fullAnswer).filter((section) => section.folded).map((section) => section.key);
  assert.deepEqual(folded, ["fullDesign", "followUps"]);
});

test("a section the model left empty or blank is not shown", () => {
  const keys = designSections({ ...fullAnswer, issues: "  \n ", followUps: "" }).map((section) => section.key);
  assert.deepEqual(keys, ["seen", "summary", "addNext", "stillToDo", "fullDesign"]);
});

test("a missing field counts as empty", () => {
  assert.deepEqual(designSections({ summary: "Only a verdict" }).map((section) => section.key), ["summary"]);
});

test("as text, each section is its title then its text, apart by a blank line, without the verdict", () => {
  const text = designAsText({ seen: "Client → App", summary: "Verdict text", addNext: "1. Add a cache" });
  assert.equal(text, "I see\nClient → App\n\nAdd next\n1. Add a cache");
});

test("as text, an answer with only a verdict is empty", () => {
  assert.equal(designAsText({ summary: "Verdict text" }), "");
});

test("a design answer's re-check button says Stress test", () => {
  assert.equal(improveLabel(DESIGN_KIND), "Stress test");
});

test("a coding answer's re-check button still says Improve", () => {
  assert.equal(improveLabel("coding"), "Improve");
});

test("an answer with no kind (the empty state) says Improve", () => {
  assert.equal(improveLabel(undefined), "Improve");
});
