// Tasks saved with the phone's Save button: one folder per task holding task.json and the screens the AI saw
// (screen-1.jpg, screen-2.jpg, …). Kept until deleted from the Mac app's History.
//
// A folder is named "<local date>_<local time>_<summary words>_<start of the id>" (2100-01-02_0304_use-a-map_0b6f9a52)
// so a task is easy to find on disk. Tasks saved by older versions sit in a folder named by the bare id and keep
// working. Folders are found by the task's id, never by a name taken from a request.
const fs = require("fs");
const path = require("path");

const TASK_FILE = "task.json";
/** Answer ids are UUIDs (crypto.randomUUID); anything else could name a path outside the folder. */
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** File extension per screenshot type the server accepts (ALLOWED_IMAGE_TYPES and the JPEG frames). */
const SCREEN_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};
/** How much of the summary goes into a folder name. */
const SUMMARY_SLUG_MAX_LENGTH = 40;
/** Folder-name words for a summary with no Latin letters or digits (or none at all). */
const FALLBACK_SLUG = "task";
/** How much of the id ends a folder name; the full id is used if another task's folder already has that name. */
const ID_PREFIX_LENGTH = 8;
const FOLDER_NAME_SEPARATOR = "_";

function isTaskId(id) {
  return typeof id === "string" && TASK_ID_PATTERN.test(id);
}

/** The summary as lowercase a–z/0–9 words joined by dashes (accents dropped), cut to SUMMARY_SLUG_MAX_LENGTH. */
function summarySlug(summary) {
  const slug = String(summary ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SUMMARY_SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug || FALLBACK_SLUG;
}

/** "2100-01-02_0304" in the Mac's local time, so it matches the clock the person saw. */
function localTimeStamp(date) {
  const pad = (number) => String(number).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}${FOLDER_NAME_SEPARATOR}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Whether a folder with this name may hold the task with this id (old id-named folders included). */
function isFolderNameOf(name, id) {
  return name === id || name.endsWith(`${FOLDER_NAME_SEPARATOR}${id.slice(0, ID_PREFIX_LENGTH)}`) || name.endsWith(`${FOLDER_NAME_SEPARATOR}${id}`);
}

/** The task.json in `folder`, or null when there is none or it cannot be read. */
function readTaskFile(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, TASK_FILE), "utf8"));
  } catch {
    return null;
  }
}

/** Names of the folders directly in `dir` (none when it does not exist yet). */
function folderNames(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** Folders directly in `dir` whose task.json holds a task whose id the folder name belongs to. */
function taskFolders(dir) {
  return folderNames(dir)
    .map((name) => ({ name, task: readTaskFile(path.join(dir, name)) }))
    .filter(({ task, name }) => task && isTaskId(task.id) && isFolderNameOf(name, task.id));
}

/** The folder holding the task with this id, or null when there is none. Only folders named for it are read. */
function findTaskFolder(dir, id) {
  if (!isTaskId(id)) {
    return null;
  }
  const name = folderNames(dir)
    .filter((candidate) => isFolderNameOf(candidate, id))
    .find((candidate) => readTaskFile(path.join(dir, candidate))?.id === id);
  return name ? path.join(dir, name) : null;
}

/** A readable folder for a task saved for the first time at `now`; never the folder of another task. */
function newTaskFolder(dir, task, now) {
  const start = `${localTimeStamp(now)}${FOLDER_NAME_SEPARATOR}${summarySlug(task.summary)}${FOLDER_NAME_SEPARATOR}`;
  const shortName = path.join(dir, `${start}${task.id.slice(0, ID_PREFIX_LENGTH)}`);
  return fs.existsSync(shortName) ? path.join(dir, `${start}${task.id}`) : shortName;
}

/** Writes task.json through a temporary file, so a half-written file is never read as a task. */
function writeTaskFile(folder, record) {
  const taskPath = path.join(folder, TASK_FILE);
  const temporaryPath = `${taskPath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temporaryPath, taskPath);
}

/**
 * Saves `task` (the answer's fields, id and explanation) with `screens` ([{ mimeType, bytes }], in order), replacing an
 * earlier save of the same id in the same folder (its name stays as first given). task.json is written last. `now` is
 * the save time. Returns whether it replaced an earlier save.
 */
function saveTask(dir, task, screens, now = new Date()) {
  if (!isTaskId(task.id)) {
    throw new Error(`"${task.id}" is not a task id.`);
  }
  const unknownType = screens.find(({ mimeType }) => !SCREEN_EXTENSIONS[mimeType]);
  if (unknownType) {
    throw new Error(`No file name for a screen of type "${unknownType.mimeType}".`);
  }
  const earlierFolder = findTaskFolder(dir, task.id);
  const folder = earlierFolder ?? newTaskFolder(dir, task, now);
  fs.mkdirSync(folder, { recursive: true });
  const savedScreens = screens.map(({ mimeType, bytes }, index) => {
    const file = `screen-${index + 1}.${SCREEN_EXTENSIONS[mimeType]}`;
    fs.writeFileSync(path.join(folder, file), bytes);
    return { file, mimeType };
  });
  writeTaskFile(folder, { ...task, savedAt: now.toISOString(), screens: savedScreens });
  return { updated: earlierFolder !== null };
}

/**
 * Adds an explanation fetched after Save to the saved task, only if it is still the version that was explained (same
 * `createdAt`: Improve makes a new one) and has none yet: one the person already got with Explain is kept. Returns
 * whether that version is saved with an explanation; false when the task was deleted or changed meanwhile.
 */
function addExplanation(dir, id, createdAt, explanation) {
  const folder = findTaskFolder(dir, id);
  const task = folder && readTaskFile(folder);
  if (!task || task.createdAt !== createdAt) {
    return false;
  }
  if (task.explanation === "") {
    writeTaskFile(folder, { ...task, explanation });
  }
  return true;
}

/** The saved task, or null when there is none with that id or its file cannot be read. */
function readTask(dir, id) {
  const folder = findTaskFolder(dir, id);
  return folder && readTaskFile(folder);
}

/** Every readable saved task, most recently saved first, with just what the History list shows. */
function listTasks(dir) {
  return taskFolders(dir)
    .map(({ task }) => ({
      id: task.id,
      savedAt: task.savedAt,
      summary: task.summary,
      detectedContentType: task.detectedContentType,
      screenCount: task.screens.length,
    }))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Path and type of screen `number` (1-based) of a saved task, or null when there is no such screen. */
function screenFile(dir, id, number) {
  const folder = findTaskFolder(dir, id);
  const task = folder && readTaskFile(folder);
  if (!task || !Number.isInteger(number) || number < 1 || number > task.screens.length) {
    return null;
  }
  const { file, mimeType } = task.screens[number - 1];
  return { path: path.join(folder, file), mimeType };
}

/** Removes a saved task and its screens; false when there was none with that id. */
function deleteTask(dir, id) {
  const folder = findTaskFolder(dir, id);
  if (!folder) {
    return false;
  }
  fs.rmSync(folder, { recursive: true });
  return true;
}

module.exports = { addExplanation, deleteTask, isTaskId, listTasks, readTask, saveTask, screenFile };
