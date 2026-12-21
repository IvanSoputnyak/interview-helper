// Saved tasks on disk (lib/saved-tasks.js), in a throwaway folder whose path has a space and a non-ASCII letter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { addExplanation, deleteTask, isTaskId, listTasks, readTask, saveTask, screenFile } = require("../lib/saved-tasks");

const TASK_ID = "0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69";
const OTHER_TASK_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const JPEG = "image/jpeg";
/** A local time (year 2100, so never "today"): folder names use the Mac's local date and time. */
const SAVE_TIME = new Date(2100, 0, 2, 3, 4, 5);
const LATER_SAVE_TIME = new Date(2100, 0, 3, 9, 30, 0);

const createdDirs = [];
test.after(() => createdDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function freshDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ih saved ü-"));
  createdDirs.push(dir);
  return dir;
}

function task(fields = {}) {
  return {
    id: TASK_ID,
    createdAt: "2100-01-02T03:04:05.000Z",
    summary: "Use a map",
    question: "Two sum",
    codeSnippet: "return []",
    solution: "",
    timeComplexity: "",
    spaceComplexity: "",
    detectedContentType: "coding_problem",
    explanation: "",
    ...fields,
  };
}

/** Names of the folders in `dir`. */
function folderNames(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** The folder saveTask made for `id` (its name ends with the start of the id). */
function folderOf(dir, id) {
  return path.join(dir, folderNames(dir).find((name) => name.endsWith(`_${id.slice(0, 8)}`)));
}

function screen(byte, mimeType = JPEG) {
  return { mimeType, bytes: Buffer.from([0xff, 0xd8, byte]) };
}

test("a task id must be a UUID", () => {
  assert.equal(isTaskId(TASK_ID), true);
});

test("a path-like id is not a task id", () => {
  assert.equal(isTaskId("../package"), false);
});

test("a non-string id is not a task id", () => {
  assert.equal(isTaskId(undefined), false);
});

test("a saved task reads back with its fields", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  assert.equal(readTask(dir, TASK_ID).summary, "Use a map");
});

test("a saved task records when it was saved", () => {
  const dir = freshDir();
  const before = Date.now();
  saveTask(dir, task(), []);
  assert.ok(Date.parse(readTask(dir, TASK_ID).savedAt) >= before);
});

test("a first save reports it is not an update", () => {
  assert.deepEqual(saveTask(freshDir(), task(), []), { updated: false });
});

test("saving the same task again reports an update", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  assert.deepEqual(saveTask(dir, task({ summary: "Improved" }), []), { updated: true });
});

test("saving the same task again replaces its fields", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  saveTask(dir, task({ summary: "Improved" }), []);
  assert.equal(readTask(dir, TASK_ID).summary, "Improved");
});

test("saving the same task again keeps one entry", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  saveTask(dir, task(), []);
  assert.equal(listTasks(dir).length, 1);
});

test("screens are stored in order, numbered from 1", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1), screen(2)]);
  assert.deepEqual(fs.readFileSync(screenFile(dir, TASK_ID, 2).path), screen(2).bytes);
});

test("a PNG screen keeps its type", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1, "image/png")]);
  assert.equal(screenFile(dir, TASK_ID, 1).mimeType, "image/png");
});

test("a PNG screen is stored with a .png name", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1, "image/png")]);
  assert.equal(path.basename(screenFile(dir, TASK_ID, 1).path), "screen-1.png");
});

test("saving a screen of an unknown image type throws instead of writing a file without a proper name", () => {
  assert.throws(() => saveTask(freshDir(), task(), [screen(1, "image/bmp")]), /image\/bmp/);
});

test("there is no screen 0", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)]);
  assert.equal(screenFile(dir, TASK_ID, 0), null);
});

test("there is no screen past the last one", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)]);
  assert.equal(screenFile(dir, TASK_ID, 2), null);
});

test("a fractional screen number finds nothing", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)]);
  assert.equal(screenFile(dir, TASK_ID, 1.5), null);
});

test("saving with an id that is not a UUID throws instead of writing outside the folder", () => {
  assert.throws(() => saveTask(freshDir(), task({ id: "../escape" }), []), /not a task id/);
});

test("the list of a folder that does not exist yet is empty", () => {
  assert.deepEqual(listTasks(path.join(freshDir(), "missing")), []);
});

test("the list shows the most recently saved task first", async () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  // Save times are in milliseconds: make sure the second save is later.
  await new Promise((resolve) => setTimeout(resolve, 5));
  saveTask(dir, task({ id: OTHER_TASK_ID }), []);
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [OTHER_TASK_ID, TASK_ID]);
});

test("a list entry has the id, save time, summary, kind and screen count", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1), screen(2)]);
  const [entry] = listTasks(dir);
  assert.deepEqual(Object.keys(entry).sort(), ["detectedContentType", "id", "savedAt", "screenCount", "summary"]);
});

test("a list entry counts the screens", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1), screen(2)]);
  assert.equal(listTasks(dir)[0].screenCount, 2);
});

test("a task whose file is corrupt is left out of the list", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  saveTask(dir, task({ id: OTHER_TASK_ID }), []);
  fs.writeFileSync(path.join(folderOf(dir, OTHER_TASK_ID), "task.json"), "{ not json");
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [TASK_ID]);
});

test("a folder that is not named like a task is left out of the list, even with a task file in it", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  fs.cpSync(folderOf(dir, TASK_ID), path.join(dir, "notes"), { recursive: true });
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [TASK_ID]);
});

test("reading an unknown task finds nothing", () => {
  assert.equal(readTask(freshDir(), TASK_ID), null);
});

test("reading a path-like id finds nothing, even when that path has a task file", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  fs.cpSync(folderOf(dir, TASK_ID), path.join(dir, "outside"), { recursive: true });
  assert.equal(readTask(path.join(dir, "inner"), "../outside"), null);
});

test("deleting a task removes it", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)]);
  deleteTask(dir, TASK_ID);
  assert.deepEqual(folderNames(dir), []);
});

test("deleting a task reports it was there", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  assert.equal(deleteTask(dir, TASK_ID), true);
});

test("deleting an unknown task reports nothing was deleted", () => {
  assert.equal(deleteTask(freshDir(), TASK_ID), false);
});

test("deleting a path-like id deletes nothing", () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, "keep.txt"), "x");
  deleteTask(path.join(dir, "sub"), "../keep.txt");
  assert.equal(fs.existsSync(path.join(dir, "keep.txt")), true);
});

// Folder names: "<local date>_<local time>_<summary words>_<start of the id>", so a task is easy to find on disk.

test("a new task's folder is named by its local save time, summary and the start of its id", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_use-a-map_0b6f9a52"]);
});

test("accents in the summary become plain letters in the folder name", () => {
  const dir = freshDir();
  saveTask(dir, task({ summary: "Café résumé" }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_cafe-resume_0b6f9a52"]);
});

test("a summary with no Latin letters or digits is named task", () => {
  const dir = freshDir();
  saveTask(dir, task({ summary: "Найти путь 🚀" }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_task_0b6f9a52"]);
});

test("an empty summary is named task", () => {
  const dir = freshDir();
  saveTask(dir, task({ summary: "" }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_task_0b6f9a52"]);
});

test("a missing summary is named task", () => {
  const dir = freshDir();
  saveTask(dir, task({ summary: undefined }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_task_0b6f9a52"]);
});

test("a long summary is cut to 40 characters without a trailing dash", () => {
  const dir = freshDir();
  saveTask(dir, task({ summary: "Implement the datacenter registry, Haversine distance and routing" }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_implement-the-datacenter-registry-havers_0b6f9a52"]);
});

test("a summary cut right after a word does not end the name with a dash", () => {
  const dir = freshDir();
  // The 41st character is a space: the cut at 40 must not leave "...-" behind.
  saveTask(dir, task({ summary: `${"a".repeat(39)} b` }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), [`2100-01-02_0304_${"a".repeat(39)}_0b6f9a52`]);
});

test("slashes, dots and quotes in the summary stay inside the saved-tasks folder", () => {
  const dir = path.join(freshDir(), "saved");
  saveTask(dir, task({ summary: '../../"escape" \\ it' }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_escape-it_0b6f9a52"]);
});

test("two tasks saved in the same minute with the same summary get their own folders", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  saveTask(dir, task({ id: OTHER_TASK_ID }), [], SAVE_TIME);
  assert.equal(folderNames(dir).length, 2);
});

test("a task whose id starts like another's, saved in the same minute, gets the full id in its folder name", () => {
  const dir = freshDir();
  const lookalikeId = `${TASK_ID.slice(0, 8)}-1111-4111-8111-111111111111`;
  saveTask(dir, task(), [], SAVE_TIME);
  saveTask(dir, task({ id: lookalikeId }), [], SAVE_TIME);
  assert.ok(folderNames(dir).includes(`2100-01-02_0304_use-a-map_${lookalikeId}`));
});

test("a task whose id starts like another's reads back as itself, not the other", () => {
  const dir = freshDir();
  const lookalikeId = `${TASK_ID.slice(0, 8)}-1111-4111-8111-111111111111`;
  saveTask(dir, task(), [], SAVE_TIME);
  saveTask(dir, task({ id: lookalikeId, summary: "Look-alike" }), [], SAVE_TIME);
  assert.equal(readTask(dir, lookalikeId).summary, "Look-alike");
});

test("saving again keeps the folder name, even when the summary changed", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  saveTask(dir, task({ summary: "Improved answer" }), [], LATER_SAVE_TIME);
  assert.deepEqual(folderNames(dir), ["2100-01-02_0304_use-a-map_0b6f9a52"]);
});

test("the save time recorded is the time of the save", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  assert.equal(readTask(dir, TASK_ID).savedAt, SAVE_TIME.toISOString());
});

// Tasks saved before readable names were kept in a folder named by the bare id; they keep working.

/** Writes a task the way older versions did: in a folder named by its id. */
function saveOldStyle(dir, fields = {}) {
  const folder = path.join(dir, TASK_ID);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "screen-1.jpg"), screen(1).bytes);
  const record = { ...task(fields), savedAt: "2100-01-01T00:00:00.000Z", screens: [{ file: "screen-1.jpg", mimeType: JPEG }] };
  fs.writeFileSync(path.join(folder, "task.json"), JSON.stringify(record));
}

test("a task in an old id-named folder reads back", () => {
  const dir = freshDir();
  saveOldStyle(dir);
  assert.equal(readTask(dir, TASK_ID).summary, "Use a map");
});

test("a task in an old id-named folder is listed", () => {
  const dir = freshDir();
  saveOldStyle(dir);
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [TASK_ID]);
});

test("a screen of a task in an old id-named folder is found", () => {
  const dir = freshDir();
  saveOldStyle(dir);
  assert.equal(screenFile(dir, TASK_ID, 1).path, path.join(dir, TASK_ID, "screen-1.jpg"));
});

test("saving a task in an old id-named folder again keeps that folder", () => {
  const dir = freshDir();
  saveOldStyle(dir);
  saveTask(dir, task({ summary: "Improved" }), [], SAVE_TIME);
  assert.deepEqual(folderNames(dir), [TASK_ID]);
});

test("a task in an old id-named folder can be deleted", () => {
  const dir = freshDir();
  saveOldStyle(dir);
  deleteTask(dir, TASK_ID);
  assert.deepEqual(folderNames(dir), []);
});

test("a folder named like a task but holding another task's file is not that task", () => {
  const dir = freshDir();
  saveTask(dir, task({ id: OTHER_TASK_ID }), [], SAVE_TIME);
  fs.cpSync(folderOf(dir, OTHER_TASK_ID), path.join(dir, `2100-01-02_0304_use-a-map_${TASK_ID.slice(0, 8)}`), { recursive: true });
  assert.equal(readTask(dir, TASK_ID), null);
});

test("a task file whose id is not a task id is left out of the list", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  const taskPath = path.join(folderOf(dir, TASK_ID), "task.json");
  fs.writeFileSync(taskPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(taskPath, "utf8")), id: 7 }));
  assert.deepEqual(listTasks(dir), []);
});

// addExplanation: the explanation fetched after Save is added only to the same version of the same task.

test("an explanation added to a saved task reads back", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  addExplanation(dir, TASK_ID, task().createdAt, "Idea: use a map.");
  assert.equal(readTask(dir, TASK_ID).explanation, "Idea: use a map.");
});

test("adding an explanation reports it was added", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  assert.equal(addExplanation(dir, TASK_ID, task().createdAt, "Idea."), true);
});

test("adding an explanation keeps the rest of the task", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)], SAVE_TIME);
  const before = readTask(dir, TASK_ID);
  addExplanation(dir, TASK_ID, task().createdAt, "Idea.");
  assert.deepEqual(readTask(dir, TASK_ID), { ...before, explanation: "Idea." });
});

test("an explanation of an older version (before Improve) is not added", () => {
  const dir = freshDir();
  saveTask(dir, task({ createdAt: "2100-01-02T03:10:00.000Z", codeSnippet: "improved" }), [], SAVE_TIME);
  assert.equal(addExplanation(dir, TASK_ID, task().createdAt, "Idea: about the old code."), false);
});

test("an explanation of an older version leaves the saved explanation alone", () => {
  const dir = freshDir();
  saveTask(dir, task({ createdAt: "2100-01-02T03:10:00.000Z" }), [], SAVE_TIME);
  addExplanation(dir, TASK_ID, task().createdAt, "Idea: about the old code.");
  assert.equal(readTask(dir, TASK_ID).explanation, "");
});

test("an explanation for a deleted task is not added", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  deleteTask(dir, TASK_ID);
  assert.equal(addExplanation(dir, TASK_ID, task().createdAt, "Idea."), false);
});

test("an explanation for a deleted task does not bring its folder back", () => {
  const dir = freshDir();
  saveTask(dir, task(), [], SAVE_TIME);
  deleteTask(dir, TASK_ID);
  addExplanation(dir, TASK_ID, task().createdAt, "Idea.");
  assert.deepEqual(folderNames(dir), []);
});

test("an explanation is not added over the one the task already has", () => {
  const dir = freshDir();
  saveTask(dir, task({ explanation: "Idea: shown on the phone." }), [], SAVE_TIME);
  addExplanation(dir, TASK_ID, task().createdAt, "Idea: written later.");
  assert.equal(readTask(dir, TASK_ID).explanation, "Idea: shown on the phone.");
});

test("a task that already has an explanation counts as explained", () => {
  const dir = freshDir();
  saveTask(dir, task({ explanation: "Idea: shown on the phone." }), [], SAVE_TIME);
  assert.equal(addExplanation(dir, TASK_ID, task().createdAt, "Idea: written later."), true);
});

test("an explanation for a path-like id is not added", () => {
  assert.equal(addExplanation(freshDir(), "../escape", task().createdAt, "Idea."), false);
});
