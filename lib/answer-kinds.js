// The two kinds of answer the server makes, each with its own prompts and output fields (shared/analysis-contract.json):
// "coding" for Capture & analyze, "design" for the phone's Design check (system design on a whiteboard such as draw.io).
// Every live analysis carries its `kind`, so Improve, Explain and Save use the prompts of the answer they work on.
const contract = require("../shared/analysis-contract.json");
const {
  EXPLAIN_SYSTEM_PROMPT,
  IMPROVE_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  analysisJsonSchema,
  buildExplainPrompt,
  buildImprovePrompt,
  contextLines,
  jsonSchemaFor,
  pickAnalysisFields,
  stripCodeFences,
  withOriginalQuestionIfMissing,
  withoutInlineCodeMarks,
} = require("./analysis-schema");
const { streamedAnswer } = require("./partial-analysis");
const { DESIGN_KIND, designAsText } = require("../public/design-format");

const CODING_KIND = "coding";
const design = contract.systemDesign;
const DESIGN_KEYS = design.fields.map((field) => field.key);
const DESIGN_SCHEMA = jsonSchemaFor(design.fields);
/** What the phone shows of a design answer while it is still being written (the contract writes these first). */
const DESIGN_STREAMED_KEYS = ["seen", "summary", "addNext"];
/** "Add next" is a glance list: the prompt asks for at most this many lines and the server keeps no more. */
const MAX_ADD_NEXT_LINES = 3;
/** A design answer is filed as this content type, so the Mac app's History treats it like any other answer. */
const DESIGN_CONTENT_TYPE = "system_design";
/** A stress test rewrites the design but must keep what was read from the board and the task itself. */
const DESIGN_KEYS_KEPT_BY_STRESS_TEST = ["seen", "question"];
const NO_SUMMARY = "No summary";

/** Every design field of `answer` as a string (missing ones empty), in the contract's order. */
function pickDesignFields(answer) {
  return Object.fromEntries(DESIGN_KEYS.map((key) => [key, answer[key] || ""]));
}

/** The first `MAX_ADD_NEXT_LINES` non-blank lines of `text`, trimmed. */
function firstAddNextLines(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_ADD_NEXT_LINES)
    .join("\n");
}

/** Every schema field as a string; `question` falls back to `summary` (matches ScreenAnalysis.fromParsedJSON). */
function normalizeCodingAnswer(parsed) {
  const fields = withoutInlineCodeMarks(pickAnalysisFields(parsed));
  return {
    ...fields,
    summary: fields.summary || NO_SUMMARY,
    question: fields.question || fields.summary,
    codeSnippet: stripCodeFences(fields.codeSnippet),
    detectedContentType: fields.detectedContentType || "unknown",
  };
}

/** Every design field as plain text, "Add next" cut to its limit, filed as a system design answer. */
function normalizeDesignAnswer(parsed) {
  const fields = withoutInlineCodeMarks(pickDesignFields(parsed));
  return {
    ...fields,
    summary: fields.summary || NO_SUMMARY,
    addNext: firstAddNextLines(fields.addNext),
    detectedContentType: DESIGN_CONTENT_TYPE,
  };
}

/** The stress-tested design, keeping what was read from the board and the task where the model left them empty. */
function withOriginalBoardIfMissing(parsed, original) {
  const kept = DESIGN_KEYS_KEPT_BY_STRESS_TEST.filter((key) => !parsed[key]).map((key) => [key, original[key] || ""]);
  return { ...parsed, ...Object.fromEntries(kept) };
}

/** Instructions, a blank line, then the design as "Current <key>: <value>" lines. */
function designSolutionPrompt(instructions, answer) {
  return [...instructions, "", ...contextLines(answer, design.contextKeys, "Current")].join("\n");
}

/**
 * A saved design task: its design fields, plus the fields the Mac app's History reads for every saved task
 * (SavedTask in SavedTasks.swift), so it opens there and Copy as text includes the whole design.
 */
function savedDesignFields(answer) {
  return {
    ...pickDesignFields(answer),
    solution: designAsText(answer),
    codeSnippet: "",
    timeComplexity: "",
    spaceComplexity: "",
    detectedContentType: DESIGN_CONTENT_TYPE,
  };
}

const ANSWER_KINDS = {
  [CODING_KIND]: {
    systemPrompt: SYSTEM_PROMPT,
    format: { name: "screen_analysis", schema: analysisJsonSchema },
    improveFormat: { name: "screen_analysis_improved", schema: analysisJsonSchema },
    // Coding partials keep their original shape ({ summary, codeSnippet }), which the viewer reads as coding.
    partialAnswer: (text) => streamedAnswer(text),
    normalize: normalizeCodingAnswer,
    pickFields: pickAnalysisFields,
    keepFromOriginal: withOriginalQuestionIfMissing,
    improveSystemPrompt: IMPROVE_SYSTEM_PROMPT,
    improvePrompt: buildImprovePrompt,
    explainSystemPrompt: EXPLAIN_SYSTEM_PROMPT,
    explainPrompt: buildExplainPrompt,
    savedFields: pickAnalysisFields,
  },
  [DESIGN_KIND]: {
    systemPrompt: design.systemPrompt,
    format: { name: "design_check", schema: DESIGN_SCHEMA },
    improveFormat: { name: "design_check_stress_test", schema: DESIGN_SCHEMA },
    partialAnswer: (text) => ({ kind: DESIGN_KIND, ...streamedAnswer(text, DESIGN_STREAMED_KEYS) }),
    normalize: normalizeDesignAnswer,
    pickFields: pickDesignFields,
    keepFromOriginal: withOriginalBoardIfMissing,
    improveSystemPrompt: design.improveSystemPrompt,
    improvePrompt: (answer) => designSolutionPrompt(design.improveInstructions, answer),
    explainSystemPrompt: design.explainSystemPrompt,
    explainPrompt: (answer) => designSolutionPrompt(design.explainInstructions, answer),
    savedFields: savedDesignFields,
  },
};

/** The kind entry for `kind`; throws for anything else, since every analysis is made with one of them. */
function answerKind(kind) {
  const entry = ANSWER_KINDS[kind];
  if (!entry) {
    throw new Error(`Unknown answer kind "${kind}".`);
  }
  return entry;
}

/** The live analysis when it is a Design check, which a new Design check then compares against; otherwise null. */
function previousDesignCheck(liveAnalysis) {
  return liveAnalysis.id && liveAnalysis.kind === DESIGN_KIND ? liveAnalysis : null;
}

/**
 * The Design check prompt: for several screens the multi-screen note and a blank line first; with a `previous`
 * check, a blank line, the note on comparing, and that check as "Previous <key>: <value>" lines last.
 */
function buildDesignCheckPrompt({ multiScreen, previous }) {
  const lines = multiScreen ? [design.multiScreenNote, ""] : [];
  lines.push(...design.analyzePrompt);
  if (previous) {
    lines.push("", design.previousCheckNote, ...contextLines(previous, design.previousCheckKeys, "Previous"));
  }
  return lines.join("\n");
}

module.exports = {
  CODING_KIND,
  DESIGN_KIND,
  MAX_ADD_NEXT_LINES,
  answerKind,
  buildDesignCheckPrompt,
  previousDesignCheck,
};
