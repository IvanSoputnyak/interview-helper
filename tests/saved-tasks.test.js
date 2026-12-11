// Saved tasks on disk (lib/saved-tasks.js), in a throwaway folder whose path has a space and a non-ASCII letter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { deleteTask, isTaskId, listTasks, readTask, saveTask, screenFile } = require("../lib/saved-tasks");

const TASK_ID = "0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69";
const OTHER_TASK_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const JPEG = "image/jpeg";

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
  fs.writeFileSync(path.join(dir, OTHER_TASK_ID, "task.json"), "{ not json");
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [TASK_ID]);
});

test("a folder that is not named like a task is left out of the list, even with a task file in it", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  fs.cpSync(path.join(dir, TASK_ID), path.join(dir, "notes"), { recursive: true });
  assert.deepEqual(listTasks(dir).map((entry) => entry.id), [TASK_ID]);
});

test("reading an unknown task finds nothing", () => {
  assert.equal(readTask(freshDir(), TASK_ID), null);
});

test("reading a path-like id finds nothing, even when that path has a task file", () => {
  const dir = freshDir();
  saveTask(dir, task(), []);
  fs.cpSync(path.join(dir, TASK_ID), path.join(dir, "outside"), { recursive: true });
  assert.equal(readTask(path.join(dir, "inner"), "../outside"), null);
});

test("deleting a task removes it", () => {
  const dir = freshDir();
  saveTask(dir, task(), [screen(1)]);
  deleteTask(dir, TASK_ID);
  assert.equal(fs.existsSync(path.join(dir, TASK_ID)), false);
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
