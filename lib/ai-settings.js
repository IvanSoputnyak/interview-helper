// Model and reasoning effort for every AI request. The Mac app's Settings sends them (POST /api/settings), so one
// choice applies to the phone and the Mac; they are saved to a file so a server restart keeps them.
const fs = require("fs");
const path = require("path");
const contract = require("../shared/analysis-contract.json");

const MODEL_CHOICES = contract.modelChoices.map((choice) => choice.model);
const REASONING_EFFORTS = contract.reasoningEfforts;

/** `settings` if both values are on the contract's lists, otherwise null. */
function validSettings(settings) {
  const { model, reasoningEffort } = settings || {};
  if (!MODEL_CHOICES.includes(model) || !REASONING_EFFORTS.includes(reasoningEffort)) {
    return null;
  }
  return { model, reasoningEffort };
}

/** The saved settings, or `fallback` when nothing valid is saved yet (first run, or a hand-edited file). */
function loadSettings(filePath, fallback) {
  try {
    return validSettings(JSON.parse(fs.readFileSync(filePath, "utf8"))) || fallback;
  } catch {
    return fallback;
  }
}

function saveSettings(filePath, settings) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(settings, null, 2)}\n`);
}

module.exports = { MODEL_CHOICES, REASONING_EFFORTS, loadSettings, saveSettings, validSettings };
