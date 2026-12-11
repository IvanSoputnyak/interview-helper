// Tasks saved with the phone's Save button: one folder per task (named by the answer's id) holding task.json and the
// screens the AI saw (screen-1.jpg, screen-2.jpg, …). Kept until deleted from the Mac app's History.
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

function isTaskId(id) {
  return typeof id === "string" && TASK_ID_PATTERN.test(id);
}

function taskDir(dir, id) {
  return path.join(dir, id);
}

/**
 * Saves `task` (the answer's fields, id and explanation) with `screens` ([{ mimeType, bytes }], in order), replacing an
 * earlier save of the same id. task.json is written last, through a temporary file, so a half-written save is never
 * read as a task. Returns whether it replaced an earlier save.
 */
function saveTask(dir, task, screens) {
  if (!isTaskId(task.id)) {
    throw new Error(`"${task.id}" is not a task id.`);
  }
  const unknownType = screens.find(({ mimeType }) => !SCREEN_EXTENSIONS[mimeType]);
  if (unknownType) {
    throw new Error(`No file name for a screen of type "${unknownType.mimeType}".`);
  }
  const folder = taskDir(dir, task.id);
  const taskPath = path.join(folder, TASK_FILE);
  const updated = fs.existsSync(taskPath);
  fs.mkdirSync(folder, { recursive: true });
  const savedScreens = screens.map(({ mimeType, bytes }, index) => {
    const file = `screen-${index + 1}.${SCREEN_EXTENSIONS[mimeType]}`;
    fs.writeFileSync(path.join(folder, file), bytes);
    return { file, mimeType };
  });
  const record = { ...task, savedAt: new Date().toISOString(), screens: savedScreens };
  const temporaryPath = `${taskPath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temporaryPath, taskPath);
  return { updated };
}

/** The saved task, or null when there is none with that id or its file cannot be read. */
function readTask(dir, id) {
  if (!isTaskId(id)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(path.join(taskDir(dir, id), TASK_FILE), "utf8"));
  } catch {
    return null;
  }
}

/** Every readable saved task, most recently saved first, with just what the History list shows. */
function listTasks(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    // readTask finds nothing for a folder that is not a task (its name is not a task id) or has no readable task.json.
    .map((entry) => readTask(dir, entry.name))
    .filter(Boolean)
    .map((task) => ({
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
  const task = readTask(dir, id);
  if (!task || !Number.isInteger(number) || number < 1 || number > task.screens.length) {
    return null;
  }
  const { file, mimeType } = task.screens[number - 1];
  return { path: path.join(taskDir(dir, id), file), mimeType };
}

/** Removes a saved task and its screens; false when there was none with that id. */
function deleteTask(dir, id) {
  if (!isTaskId(id) || !fs.existsSync(taskDir(dir, id))) {
    return false;
  }
  fs.rmSync(taskDir(dir, id), { recursive: true });
  return true;
}

module.exports = { deleteTask, isTaskId, listTasks, readTask, saveTask, screenFile };
