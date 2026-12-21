const test = require("node:test");
const assert = require("node:assert/strict");

const contract = require("../shared/analysis-contract.json");
const {
  CODING_KIND,
  DESIGN_KIND,
  MAX_ADD_NEXT_LINES,
  answerKind,
  buildDesignCheckPrompt,
  previousDesignCheck,
} = require("../lib/answer-kinds");
const {
  DEFAULT_ANALYZE_PROMPT,
  analysisJsonSchema,
  buildExplainPrompt,
  buildImprovePrompt,
} = require("../lib/analysis-schema");

const design = answerKind(DESIGN_KIND);
const coding = answerKind(CODING_KIND);
const designKeys = contract.systemDesign.fields.map((field) => field.key);
const liveDesignCheck = {
  id: "0b6f9a52-0000-4000-8000-000000000001",
  kind: DESIGN_KIND,
  seen: "Client → App → DB",
  summary: "One DB is a single point of failure",
  addNext: "1. Cache between App and DB",
  issues: "DB: only one copy",
  stillToDo: "✗ numbers",
  fullDesign: "Client → LB → App → Cache → DB",
  followUps: "Hot keys? → Cache them",
  question: "Design a URL shortener",
};

// --- the coding kind is today's behaviour, moved here unchanged ---

test("the coding kind asks for the contract analysis schema under its old name", () => {
  assert.deepEqual(coding.format, { name: "screen_analysis", schema: analysisJsonSchema });
});

test("the coding kind's improve and explain prompts are the existing ones", () => {
  const answer = { question: "Two sum", codeSnippet: "return 1" };
  assert.deepEqual([coding.improvePrompt(answer), coding.explainPrompt(answer)], [buildImprovePrompt(answer), buildExplainPrompt(answer)]);
});

test("a coding partial answer keeps its exact original shape", () => {
  assert.deepEqual(coding.partialAnswer('{"summary":"Use a map","codeSnippet":"x'), { summary: "Use a map", codeSnippet: "x" });
});

test("a coding answer without a question falls back to its summary", () => {
  assert.equal(coding.normalize({ summary: "Use a map" }).question, "Use a map");
});

// --- the design kind ---

test("the design kind asks for every contract design field, all required strings", () => {
  const { schema } = design.format;
  assert.deepEqual([schema.required, Object.values(schema.properties).every((p) => p.type === "string")], [designKeys, true]);
});

test("the design schema is strict: no fields beyond the contract's", () => {
  assert.equal(design.format.schema.additionalProperties, false);
});

test("design requests are told apart from coding ones by their schema names", () => {
  const names = [coding.format.name, coding.improveFormat.name, design.format.name, design.improveFormat.name];
  assert.equal(new Set(names).size, names.length);
});

test("the design kind sends the contract's design system prompt", () => {
  assert.equal(design.systemPrompt, contract.systemDesign.systemPrompt);
});

test("a design answer keeps every design field and is filed as system design", () => {
  const normalized = design.normalize(liveDesignCheck);
  assert.deepEqual(
    [designKeys.every((key) => normalized[key] === liveDesignCheck[key]), normalized.detectedContentType],
    [true, "system_design"],
  );
});

test(`Add next keeps at most ${MAX_ADD_NEXT_LINES} lines however many the model wrote`, () => {
  const addNext = "1. Cache\n2. Replica\n3. Queue\n4. CDN\n5. Monitoring";
  assert.equal(design.normalize({ addNext }).addNext, "1. Cache\n2. Replica\n3. Queue");
});

test("Add next drops blank lines before counting, so they do not push real steps out", () => {
  assert.equal(design.normalize({ addNext: "1. Cache\n\n  \n2. Replica\n3. Queue" }).addNext, "1. Cache\n2. Replica\n3. Queue");
});

test("an empty Add next stays empty", () => {
  assert.equal(design.normalize({ addNext: "" }).addNext, "");
});

test("a design answer with fields missing gets each as an empty string", () => {
  const normalized = design.normalize({ summary: "Only a verdict" });
  assert.deepEqual(designKeys.filter((key) => typeof normalized[key] !== "string"), []);
});

test("a design answer without a summary says so", () => {
  assert.equal(design.normalize({ seen: "Empty board" }).summary, "No summary");
});

test("a design answer without a task keeps the task empty instead of copying the verdict", () => {
  assert.equal(design.normalize({ summary: "Good start" }).question, "");
});

test("backticks around names are dropped from design text", () => {
  assert.equal(design.normalize({ issues: "`Redis` has one copy" }).issues, "Redis has one copy");
});

test("non-ASCII arrows and ticks are kept as written", () => {
  const stillToDo = "✓ main flow → Client\n✗ numbers: café-sized traffic";
  assert.equal(design.normalize({ stillToDo }).stillToDo, stillToDo);
});

test("a design partial answer says it is a design answer and gives I see, Verdict and Add next so far", () => {
  assert.deepEqual(design.partialAnswer('{"seen":"Client → App","summary":"Good'), {
    kind: DESIGN_KIND,
    seen: "Client → App",
    summary: "Good",
    addNext: "",
  });
});

test("a stress test that leaves I see and the task empty keeps the ones read from the board", () => {
  const kept = design.keepFromOriginal({ seen: "", question: "", summary: "Survives 10x" }, liveDesignCheck);
  assert.deepEqual([kept.seen, kept.question, kept.summary], [liveDesignCheck.seen, liveDesignCheck.question, "Survives 10x"]);
});

test("a stress test that rewrites I see keeps the model's version", () => {
  assert.equal(design.keepFromOriginal({ seen: "Client → LB → App" }, liveDesignCheck).seen, "Client → LB → App");
});

test("the stress test prompt is its instructions, a blank line, then the current design", () => {
  const prompt = design.improvePrompt(liveDesignCheck);
  assert.ok(prompt.startsWith(`${contract.systemDesign.improveInstructions.join("\n")}\n\nCurrent question: Design a URL shortener`));
});

test("the design explain prompt is its instructions, then the current design", () => {
  const prompt = design.explainPrompt(liveDesignCheck);
  assert.ok(prompt.startsWith(`${contract.systemDesign.explainInstructions.join("\n")}\n\nCurrent question:`));
});

test("the design explain prompt includes the full design", () => {
  assert.match(design.explainPrompt(liveDesignCheck), /^Current fullDesign: Client → LB → App → Cache → DB$/m);
});

test("every design context key is a design field", () => {
  const { contextKeys, previousCheckKeys } = contract.systemDesign;
  assert.deepEqual([...contextKeys, ...previousCheckKeys].filter((key) => !designKeys.includes(key)), []);
});

test("a saved design task carries the whole design as the Mac's solution text, without the verdict", () => {
  assert.equal(
    design.savedFields(liveDesignCheck).solution.split("\n\n")[0],
    "I see\nClient → App → DB",
  );
});

test("a saved design task has no code or time and memory for the Mac to show", () => {
  const saved = design.savedFields(liveDesignCheck);
  assert.deepEqual([saved.codeSnippet, saved.timeComplexity, saved.spaceComplexity], ["", "", ""]);
});

test("an unknown kind is refused loudly instead of falling back to coding", () => {
  assert.throws(() => answerKind("essay"), /Unknown answer kind "essay"/);
});

// --- comparing with the previous check ---

test("a live Design check is the previous check for the next one", () => {
  assert.equal(previousDesignCheck(liveDesignCheck), liveDesignCheck);
});

test("a live coding answer is not a previous design check", () => {
  assert.equal(previousDesignCheck({ id: "x", kind: CODING_KIND, summary: "Use a map" }), null);
});

test("the empty state after Clear is not a previous design check", () => {
  assert.equal(previousDesignCheck({ id: null, kind: CODING_KIND }), null);
});

test("the Design check prompt for one screen is exactly the contract's design prompt", () => {
  assert.equal(buildDesignCheckPrompt({ multiScreen: false, previous: null }), contract.systemDesign.analyzePrompt.join("\n"));
});

test("the Design check prompt for several screens starts with the board note and a blank line", () => {
  const prompt = buildDesignCheckPrompt({ multiScreen: true, previous: null });
  assert.ok(prompt.startsWith(`${contract.systemDesign.multiScreenNote}\n\n${contract.systemDesign.analyzePrompt[0]}`));
});

test("with a previous check, the prompt ends with the compare note and that check's lines", () => {
  const prompt = buildDesignCheckPrompt({ multiScreen: false, previous: liveDesignCheck });
  const expectedEnd = [
    contract.systemDesign.previousCheckNote,
    "Previous seen: Client → App → DB",
    "Previous summary: One DB is a single point of failure",
    "Previous addNext: 1. Cache between App and DB",
    "Previous issues: DB: only one copy",
  ].join("\n");
  assert.ok(prompt.endsWith(`\n\n${expectedEnd}`));
});

test("without a previous check, the prompt has no compare note", () => {
  assert.doesNotMatch(buildDesignCheckPrompt({ multiScreen: true, previous: null }), /checked this board before/);
});

test("the design prompt is not the coding prompt", () => {
  assert.notEqual(buildDesignCheckPrompt({ multiScreen: false, previous: null }), DEFAULT_ANALYZE_PROMPT);
});

test("a design answer with no task text is shown to the model with an empty task, not its verdict", () => {
  const prompt = design.improvePrompt({ ...liveDesignCheck, question: "" });
  assert.match(prompt, /^Current question: $/m);
});

test("for several screens with a previous check, the board note comes first and the compare note last", () => {
  const prompt = buildDesignCheckPrompt({ multiScreen: true, previous: liveDesignCheck });
  assert.deepEqual(
    [prompt.startsWith(contract.systemDesign.multiScreenNote), prompt.endsWith("Previous issues: DB: only one copy")],
    [true, true],
  );
});
