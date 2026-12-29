// Schema + prompts built from shared/analysis-contract.json (the Swift app uses the same file via
// AnalysisContract.generated.swift; tests/analysis-schema.test.js fails if that file is stale).
const contract = require("../shared/analysis-contract.json");

const CODE_FENCE = "```";
/** `name` → name: models mark code names with markdown backticks, which the viewer would show literally. */
const INLINE_CODE_MARKS = /`([^`\n]+)`/g;
/** Fields shown as plain text; codeSnippet is real code, where a backtick can be part of the language. */
const CODE_FIELD = "codeSnippet";

const ANALYSIS_KEYS = contract.fields.map((field) => field.key);
const SYSTEM_PROMPT = contract.systemPrompt;
const DEFAULT_ANALYZE_PROMPT = contract.defaultAnalyzePrompt.join("\n");
/** For several screenshots of one long task (the phone's saved screens): the note, a blank line, the default prompt. */
const MULTI_SCREEN_PROMPT = [contract.multiScreenNote, "", DEFAULT_ANALYZE_PROMPT].join("\n");
const IMPROVE_SYSTEM_PROMPT = contract.improveSystemPrompt;
const EXPLAIN_SYSTEM_PROMPT = contract.explainSystemPrompt;
const BRUTE_FORCE_SYSTEM_PROMPT = contract.bruteForceSystemPrompt;

function schemaProperty(field) {
  const property = { type: "string", description: field.description };
  if (field.enum) {
    property.enum = field.enum;
  }
  return property;
}

/** Strict JSON schema of an answer made of `fields` (contract field entries), every one a required string. */
function jsonSchemaFor(fields) {
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(fields.map((field) => [field.key, schemaProperty(field)])),
    required: fields.map((field) => field.key),
  };
}

const analysisJsonSchema = jsonSchemaFor(contract.fields);
const BRUTE_FORCE_FORMAT = { name: "brute_force", schema: jsonSchemaFor(contract.bruteForceFields) };

/** Only the schema fields of an analysis (drops id, createdAt, raw, …). */
function pickAnalysisFields(analysis) {
  return Object.fromEntries(ANALYSIS_KEYS.map((key) => [key, analysis[key] || ""]));
}

/** Model's improved fields, keeping the original question when the model left it empty (matches OpenAIAnalyzer.improvedAnalysis). */
function withOriginalQuestionIfMissing(parsed, original) {
  return parsed.question ? parsed : { ...parsed, question: original.question || "" };
}

/**
 * Instructions, a blank line, then the current answer as "Current <key>: <value>" lines; `question` falls back to
 * `summary` (matches the Swift app). Mirrors OpenAIAnalyzer.solutionPrompt.
 */
function buildSolutionPrompt(instructions, analysis) {
  const withQuestion = { ...analysis, question: analysis.question || analysis.summary || "" };
  return [...instructions, "", ...contextLines(withQuestion, contract.solutionContextKeys, "Current")].join("\n");
}

/** "<label> <key>: <value>" for each of `keys` (missing ones empty), the way the model is shown an earlier answer. */
function contextLines(answer, keys, label) {
  return keys.map((key) => `${label} ${key}: ${answer[key] || ""}`);
}

function buildImprovePrompt(analysis) {
  return buildSolutionPrompt(contract.improveInstructions, analysis);
}

/** Beginner walkthrough request; mirrors OpenAIAnalyzer.explainPrompt. */
function buildExplainPrompt(analysis) {
  return buildSolutionPrompt(contract.explainInstructions, analysis);
}

/** Request for the simplest "try everything" version of the answer's code. */
function buildBruteForcePrompt(analysis) {
  return buildSolutionPrompt(contract.bruteForceInstructions, analysis);
}

/** Drops markdown backticks around code names in plain text, keeping the names. */
function stripInlineCodeMarks(text) {
  return text.replace(INLINE_CODE_MARKS, "$1");
}

/** Every text field of `fields` without inline-code backticks; the code itself is left untouched. */
function withoutInlineCodeMarks(fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, key === CODE_FIELD ? value : stripInlineCodeMarks(value)]),
  );
}

/** Removes one fence pair wrapping the whole snippet (```lang … ```); anything else is returned unchanged. */
function stripCodeFences(code) {
  const lines = code.trim().split("\n");
  const wrapped =
    lines.length >= 2 &&
    lines[0].startsWith(CODE_FENCE) &&
    lines[lines.length - 1].trim() === CODE_FENCE;
  return wrapped ? lines.slice(1, -1).join("\n") : code;
}

/** The model's brute-force reply with every field as clean text, or null when it is not JSON (cut off or refused). */
function parseBruteForce(outputText) {
  let parsed;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    return null;
  }
  const picked = Object.fromEntries(contract.bruteForceFields.map(({ key }) => [key, parsed[key] || ""]));
  const fields = withoutInlineCodeMarks(picked);
  return { ...fields, codeSnippet: stripCodeFences(fields.codeSnippet) };
}

module.exports = {
  ANALYSIS_KEYS,
  BRUTE_FORCE_FORMAT,
  BRUTE_FORCE_SYSTEM_PROMPT,
  DEFAULT_ANALYZE_PROMPT,
  EXPLAIN_SYSTEM_PROMPT,
  IMPROVE_SYSTEM_PROMPT,
  MULTI_SCREEN_PROMPT,
  SYSTEM_PROMPT,
  analysisJsonSchema,
  buildBruteForcePrompt,
  buildExplainPrompt,
  buildImprovePrompt,
  contextLines,
  jsonSchemaFor,
  parseBruteForce,
  pickAnalysisFields,
  stripCodeFences,
  stripInlineCodeMarks,
  withOriginalQuestionIfMissing,
  withoutInlineCodeMarks,
};
