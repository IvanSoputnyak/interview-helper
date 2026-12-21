const test = require("node:test");
const assert = require("node:assert/strict");

const { STREAMED_FIELDS, partialStringFields, streamedAnswer } = require("../lib/partial-analysis");
const contract = require("../shared/analysis-contract.json");

test("a complete object gives every string field", () => {
  assert.deepEqual(partialStringFields('{"summary":"Use a map","codeSnippet":"x = 1"}'), {
    summary: "Use a map",
    codeSnippet: "x = 1",
  });
});

test("a value still being written gives its text so far", () => {
  assert.deepEqual(partialStringFields('{"summary":"Use a ma'), { summary: "Use a ma" });
});

test("a key still being written is left out", () => {
  assert.deepEqual(partialStringFields('{"summary":"Done","codeSn'), { summary: "Done" });
});

test("whitespace between tokens is allowed", () => {
  assert.deepEqual(partialStringFields('{ "summary" : "a" ,\n "codeSnippet" : "b'), { summary: "a", codeSnippet: "b" });
});

test("escapes in code are decoded: newlines, quotes, backslashes, tabs", () => {
  assert.deepEqual(partialStringFields('{"codeSnippet":"print(\\"hi\\")\\n\\tx = \\"\\\\\\""}'), {
    codeSnippet: 'print("hi")\n\tx = "\\"',
  });
});

test("a unicode escape is decoded", () => {
  assert.deepEqual(partialStringFields('{"summary":"caf\\u00e9"}'), { summary: "café" });
});

test("an escape cut off at the end is held back until the rest arrives", () => {
  assert.deepEqual(partialStringFields('{"codeSnippet":"a\\'), { codeSnippet: "a" });
  assert.deepEqual(partialStringFields('{"codeSnippet":"a\\u00'), { codeSnippet: "a" });
});

test("a quote inside a value never ends it early", () => {
  assert.deepEqual(partialStringFields('{"codeSnippet":"s = \\"\\":\\"\\"","summary":"ok"}'), {
    codeSnippet: 's = "":""',
    summary: "ok",
  });
});

test("text that is not an object yet gives nothing", () => {
  assert.deepEqual(partialStringFields(""), {});
  assert.deepEqual(partialStringFields("  "), {});
  assert.deepEqual(partialStringFields("oops"), {});
});

test("the phone gets only the summary and code, empty until written", () => {
  assert.deepEqual(streamedAnswer('{"detectedContentType":"coding_problem","summary":"Use a'), {
    summary: "Use a",
    codeSnippet: "",
  });
});

test("the contract writes the streamed fields first, code right after the summary", () => {
  const order = contract.fields.map((field) => field.key);
  const lastStreamedIndex = Math.max(...STREAMED_FIELDS.map((key) => order.indexOf(key)));
  const longFieldsBefore = order.slice(0, lastStreamedIndex).filter((key) => !STREAMED_FIELDS.includes(key));
  assert.deepEqual(longFieldsBefore, ["detectedContentType"]);
});

test("streamedAnswer with a list of keys gives just those keys so far", () => {
  const prefix = '{"seen":"Client → App","summary":"Good st';
  assert.deepEqual(streamedAnswer(prefix, ["seen", "summary", "addNext"]), {
    seen: "Client → App",
    summary: "Good st",
    addNext: "",
  });
});

test("streamedAnswer without a list of keys still gives the summary and code", () => {
  assert.deepEqual(Object.keys(streamedAnswer('{"summary":"a"}')), STREAMED_FIELDS);
});
