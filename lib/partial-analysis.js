// Reads an analysis while the model is still writing it, so the phone can show the summary and code early.
// The model writes one JSON object of string fields, in the contract's field order (code right after the summary).

/** Fields the phone shows while the answer is still being written. */
const STREAMED_FIELDS = ["summary", "codeSnippet"];

const SIMPLE_ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
const UNICODE_ESCAPE_LENGTH = 4;

/**
 * Reads the JSON string starting just after its opening quote at `start`. Returns its text so far and the index after
 * its closing quote, or `end: null` when the text stops first (a value still being written). An escape cut off at the
 * very end is left out until the rest of it arrives.
 */
function readString(text, start) {
  let value = "";
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      return { value, end: index + 1 };
    }
    if (char !== "\\") {
      value += char;
      index += 1;
      continue;
    }
    const escaped = text[index + 1];
    if (escaped === undefined) {
      break;
    }
    if (escaped === "u") {
      const hex = text.slice(index + 2, index + 2 + UNICODE_ESCAPE_LENGTH);
      if (hex.length < UNICODE_ESCAPE_LENGTH) {
        break;
      }
      value += String.fromCharCode(parseInt(hex, 16));
      index += 2 + UNICODE_ESCAPE_LENGTH;
      continue;
    }
    value += SIMPLE_ESCAPES[escaped] ?? escaped;
    index += 2;
  }
  return { value, end: null };
}

/** Index of the next character that is not JSON whitespace. */
function skipSpace(text, index) {
  let next = index;
  while (next < text.length && /\s/.test(text[next])) {
    next += 1;
  }
  return next;
}

/**
 * The string fields readable so far from the start of a JSON object, e.g. '{"summary":"Use a ma' gives
 * { summary: "Use a ma" }. Stops at the first thing that is not a string field (or at the end of the text).
 */
function partialStringFields(jsonPrefix) {
  const fields = {};
  let index = skipSpace(jsonPrefix, 0);
  if (jsonPrefix[index] !== "{") {
    return fields;
  }
  index += 1;
  while (index < jsonPrefix.length) {
    index = skipSpace(jsonPrefix, index);
    if (jsonPrefix[index] === ",") {
      index = skipSpace(jsonPrefix, index + 1);
    }
    if (jsonPrefix[index] !== '"') {
      break;
    }
    const key = readString(jsonPrefix, index + 1);
    if (key.end === null) {
      break;
    }
    index = skipSpace(jsonPrefix, key.end);
    if (jsonPrefix[index] !== ":") {
      break;
    }
    index = skipSpace(jsonPrefix, index + 1);
    if (jsonPrefix[index] !== '"') {
      break;
    }
    const value = readString(jsonPrefix, index + 1);
    fields[key.value] = value.value;
    if (value.end === null) {
      break;
    }
    index = value.end;
  }
  return fields;
}

/** What the phone shows of an answer still being written: `streamedKeys` so far (by default the summary and code). */
function streamedAnswer(jsonPrefix, streamedKeys = STREAMED_FIELDS) {
  const fields = partialStringFields(jsonPrefix);
  return Object.fromEntries(streamedKeys.map((key) => [key, fields[key] || ""]));
}

module.exports = { STREAMED_FIELDS, partialStringFields, streamedAnswer };
