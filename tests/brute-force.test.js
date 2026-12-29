const test = require("node:test");
const assert = require("node:assert/strict");

const contract = require("../shared/analysis-contract.json");
const { BRUTE_FORCE_FORMAT, buildBruteForcePrompt, parseBruteForce } = require("../lib/analysis-schema");
const { bruteForceResultText, canBruteForce } = require("../public/brute-force-format");

const FIELD_KEYS = contract.bruteForceFields.map((field) => field.key);

test("the brute-force schema is strict and requires every contract field", () => {
  const { schema } = BRUTE_FORCE_FORMAT;
  assert.deepEqual([schema.additionalProperties, schema.required], [false, FIELD_KEYS]);
});

test("the brute-force prompt is its instructions, a blank line, then the current answer", () => {
  const prompt = buildBruteForcePrompt({ question: "Two sum", codeSnippet: "return 1" });
  assert.ok(prompt.startsWith(`${contract.bruteForceInstructions.join("\n")}\n\nCurrent question: Two sum`));
});

test("a reply with fields missing gets each as an empty string", () => {
  assert.deepEqual(parseBruteForce("{}"), Object.fromEntries(FIELD_KEYS.map((key) => [key, ""])));
});

test("code fences around the brute-force code are dropped", () => {
  assert.equal(parseBruteForce(JSON.stringify({ codeSnippet: "```python\nreturn 1\n```" })).codeSnippet, "return 1");
});

test("backticks are dropped from the text but kept in the code", () => {
  const parsed = parseBruteForce(JSON.stringify({ whySlow: "`nums` is read again", codeSnippet: "x = `ls`" }));
  assert.deepEqual([parsed.whySlow, parsed.codeSnippet], ["nums is read again", "x = `ls`"]);
});

test("non-ASCII text is kept as written", () => {
  assert.equal(parseBruteForce(JSON.stringify({ timeComplexity: "O(n²): café" })).timeComplexity, "O(n²): café");
});

test("a cut-off reply is unreadable", () => {
  assert.equal(parseBruteForce('{"summary":"Check ev'), null);
});

test("an empty reply is unreadable", () => {
  assert.equal(parseBruteForce(""), null);
});

test("an answer with code can be brute-forced", () => {
  assert.equal(canBruteForce({ codeSnippet: "return 1" }), true);
});

test("an answer with blank code cannot be brute-forced", () => {
  assert.equal(canBruteForce({ codeSnippet: " \n" }), false);
});

test("an answer with no code field (a design) cannot be brute-forced", () => {
  assert.equal(canBruteForce({ kind: "design" }), false);
});

test("the status line points to the brute-force code below", () => {
  assert.equal(bruteForceResultText({ summary: "Check every pair.", codeSnippet: "return 1" }), "Brute force below.");
});

test("without a brute-force version the status line is the model's reason", () => {
  const summary = "The code above is already brute force.";
  assert.equal(bruteForceResultText({ summary, codeSnippet: "" }), summary);
});

test("without a version or a reason the status line still says there is none", () => {
  assert.equal(bruteForceResultText({ summary: "", codeSnippet: "" }), "No separate brute-force version for this task.");
});
