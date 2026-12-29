require("dotenv").config();
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const { createServer } = require("http");
const { Server } = require("socket.io");
const OpenAI = require("openai");
const {
  BRUTE_FORCE_FORMAT,
  BRUTE_FORCE_SYSTEM_PROMPT,
  DEFAULT_ANALYZE_PROMPT,
  MULTI_SCREEN_PROMPT,
  buildBruteForcePrompt,
  parseBruteForce,
  pickAnalysisFields,
  stripInlineCodeMarks,
} = require("./lib/analysis-schema");
const {
  CODING_KIND,
  DESIGN_KIND,
  answerKind,
  buildDesignCheckPrompt,
  previousDesignCheck,
} = require("./lib/answer-kinds");
const {
  PHONE_HOST_NAME,
  announcePhoneHostName,
  hostWithPort,
  isLoopbackAddress,
  lanAddresses,
} = require("./lib/local-network");
const { loadSettings, saveSettings, validSettings } = require("./lib/ai-settings");
const { addExplanation, deleteTask, listTasks, readTask, saveTask, screenFile } = require("./lib/saved-tasks");
const { canBruteForce } = require("./public/brute-force-format");
const contract = require("./shared/analysis-contract.json");

const DEFAULT_PORT = Number(process.env.PORT) || 80;
/** Where the Mac app's model choice is kept across restarts (data/ is git-ignored). */
const SETTINGS_PATH = process.env.SETTINGS_PATH || path.join(__dirname, "data", "settings.json");
/** Tasks saved with the phone's Save button (see lib/saved-tasks.js); kept until deleted in the Mac app's History. */
const SAVED_TASKS_DIR = process.env.SAVED_TASKS_DIR || path.join(__dirname, "data", "saved");
/**
 * Until the Mac app saves a choice: .env, then the contract defaults. "low" effort answered about twice as fast as
 * the model default with the same correctness in our screenshot benchmarks.
 */
const DEFAULT_AI_SETTINGS = {
  model: contract.defaultModel,
  reasoningEffort: contract.defaultReasoningEffort,
};
const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
/** One JPEG frame of the screen shared by the Mac app (a 2048px frame is usually well under 1 MB). */
const MAX_FRAME_BYTES = 3 * 1024 * 1024;
/** A viewer that has not confirmed a frame by then (gone, or an old page that never confirms) gets the next one. */
const FRAME_ACK_TIMEOUT_MS = 5000;
/** While an answer is being written, phones get the summary and code so far at most this often. */
const PARTIAL_ANSWER_INTERVAL_MS = 150;
const FRAME_MIME_TYPE = "image/jpeg";
/** Screens saved for one long question; more makes the answer slower and costlier for little gain. */
const MAX_CAPTURED_FRAMES = 6;
const TOO_MANY_CAPTURES_MESSAGE = `Up to ${MAX_CAPTURED_FRAMES} screens. Analyze or discard them first.`;
const NOTHING_CAPTURED_MESSAGE = "No saved screens yet. Tap Capture first.";
const SAVED_TASK_NOT_FOUND_MESSAGE = "No saved task with that id.";
const EMPTY_EXPLANATION_MESSAGE = "The model returned an empty explanation. Try again.";
const NO_CODE_TO_BRUTE_FORCE_MESSAGE = "This answer has no code, so there is no brute-force version.";
const UNREADABLE_BRUTE_FORCE_MESSAGE = "The model returned an unreadable brute-force answer. Try again.";
const SAVED_TASK_CHANGED_MESSAGE = "The saved task was changed or deleted before its explanation was ready.";
const NO_SHARED_SCREEN_MESSAGE =
  "No shared screen yet. On the Mac, click IH → Share to phone.";
const ANSWER_REPLACED_MESSAGE =
  "This answer is no longer the live one (a phone cleared or replaced it, or the server was off). Capture again.";
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
  },
});

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

/** The state before any capture and after Clear: it has no id, so the phone hides the answer. */
const NO_ANALYSIS = Object.freeze({
  id: null,
  createdAt: null,
  kind: CODING_KIND,
  ...pickAnalysisFields({ summary: "No analysis yet." }),
});
let latestAnalysis = NO_ANALYSIS;
/** Model and reasoning effort for every request; changed by the Mac app's Settings (POST /api/settings). */
let aiSettings = loadSettings(SETTINGS_PATH, DEFAULT_AI_SETTINGS);
/** Latest JPEG frame of the shared screen, or null while nothing is being shared. */
let latestFrame = null;
/** Frames saved with the phone's Capture button, oldest first: the pieces of one long question. */
let capturedFrames = [];
/**
 * The screens the live analysis was made from, so Save can keep them with it. Set in the same step that makes an
 * analysis live (and Improve keeps the analysis id), so it always belongs to latestAnalysis.
 */
let liveScreens = { mimeType: FRAME_MIME_TYPE, images: [] };
/** The last explanation of the live analysis, so Save can keep it; an Improve or a new analysis makes it stale. */
let liveExplanation = { analysisId: null, text: "" };
/** Answer versions ("<id> <createdAt>") being explained after a Save, so saving again does not pay for a second one. */
const savedExplanationsInProgress = new Set();

/** Sharing the screen and uploading screenshots are for this Mac only; phones on the Wi-Fi just watch and ask. */
function requireThisMac(req, res, next) {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    return res.status(403).json({ error: "Only the Mac running the server can do this." });
  }
  return next();
}

/** Parse model JSON; on failure keep `fallback` fields and surface the raw text as the summary. */
function parseModelOutput(outputText, fallback = {}) {
  try {
    return JSON.parse(outputText);
  } catch {
    return {
      ...fallback,
      summary: outputText || "Could not parse model output.",
    };
  }
}

/** Makes `analysis` the live one and pushes it to every viewer. */
function commitAnalysis(analysis) {
  latestAnalysis = analysis;
  io.emit("analysis:update", latestAnalysis);
}

/** Responses API request; with `format` ({ name, schema }) the reply is that strict JSON, without it plain text. */
function modelRequest(system, content, format) {
  const request = {
    model: aiSettings.model,
    reasoning: { effort: aiSettings.reasoningEffort },
    input: [
      { role: "system", content: system },
      { role: "user", content },
    ],
  };
  if (format) {
    request.text = {
      format: { type: "json_schema", name: format.name, schema: format.schema, strict: true },
    };
  }
  return request;
}

function isValidFrame(frame) {
  return Buffer.isBuffer(frame) && frame.length > 0 && frame.length <= MAX_FRAME_BYTES;
}

/**
 * Sends the live frame to one viewer, one at a time: while a frame is still on its way (not yet acknowledged), newer
 * frames only replace the live one, and the viewer gets the newest once it confirms. A slow phone Wi-Fi therefore
 * skips frames instead of queueing them, so the picture is never more than one frame behind.
 */
function sendLiveFrame(socket) {
  if (socket.data.frameInFlight) {
    socket.data.frameWaiting = true;
    return;
  }
  if (!latestFrame) {
    return;
  }
  socket.data.frameInFlight = true;
  socket.timeout(FRAME_ACK_TIMEOUT_MS).emit("screen:frame", latestFrame, () => {
    socket.data.frameInFlight = false;
    if (socket.data.frameWaiting) {
      socket.data.frameWaiting = false;
      sendLiveFrame(socket);
    }
  });
}

/** Offers the new live frame to every viewer. */
function relayFrame() {
  for (const socket of io.sockets.sockets.values()) {
    sendLiveFrame(socket);
  }
}

/** Sharing ended: forget the frame so nothing analyzes or shows an old screen, and tell the viewers. */
function clearFrame() {
  latestFrame = null;
  io.emit("screen:stop");
}

/** Makes `frames` the saved screens and tells every viewer how many there are. */
function setCapturedFrames(frames) {
  capturedFrames = frames;
  io.emit("captures:update", { count: capturedFrames.length });
}

/** Port the server is bound to, or `fallback` before it listens. */
function boundPort(fallback) {
  const address = httpServer.address();
  return typeof address === "object" && address ? address.port : fallback;
}

/** Sends public/`page`.html. */
function sendPage(page) {
  return (_req, res) => res.sendFile(path.join(__dirname, "public", `${page}.html`));
}

// The phone opens the bare address (h.local), so the viewer is the home page.
app.get("/", sendPage("viewer"));

app.use(express.static(path.join(__dirname, "public")));
// Syntax highlighting for the viewer's code block, served locally so the phone needs no internet access.
app.use("/vendor/highlight", express.static(path.join(__dirname, "node_modules", "@highlightjs", "cdn-assets")));

io.on("connection", (socket) => {
  socket.emit("analysis:update", latestAnalysis);
  socket.emit("captures:update", { count: capturedFrames.length });
  // A viewer that slept through "screen:stop" still learns that sharing ended.
  if (latestFrame) {
    sendLiveFrame(socket);
  } else {
    socket.emit("screen:stop");
  }
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    hasOpenAiKey: Boolean(openai),
    model: aiSettings.model,
    reasoningEffort: aiSettings.reasoningEffort,
    port: boundPort(DEFAULT_PORT),
  });
});

app.get("/api/latest", (_req, res) => {
  res.json(latestAnalysis);
});

/** Wraps an async route so an unexpected error becomes JSON 500 with `failureMessage`. */
function jsonRoute(failureMessage, handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      console.error(`${failureMessage} ${req.method} ${req.path}:`, error);
      res.status(500).json({ error: failureMessage, details: error.message });
    }
  };
}

function requireOpenAI(_req, res, next) {
  if (!openai) {
    return res.status(400).json({ error: "OPENAI_API_KEY is missing." });
  }
  return next();
}

function requireScreenshot(req, res, next) {
  if (!req.file) {
    return res.status(400).json({ error: "Missing screenshot file." });
  }
  return next();
}

/**
 * Runs `request` as a stream and returns the whole output text. While the answer is written, every viewer gets what
 * `partialAnswer(textSoFar)` picks of it ("analysis:partial"; the summary and code for coding), so they can start
 * reading long before it is done. If it fails, the viewers are put back on the live analysis.
 */
async function streamAnswerText(request, partialAnswer) {
  let text = "";
  let lastPushAt = 0;
  let lastPushed = "";
  const pushAnswerSoFar = () => {
    const now = Date.now();
    if (now - lastPushAt < PARTIAL_ANSWER_INTERVAL_MS) {
      return;
    }
    const answer = JSON.stringify(partialAnswer(text));
    if (answer !== lastPushed) {
      lastPushAt = now;
      lastPushed = answer;
      io.emit("analysis:partial", JSON.parse(answer));
    }
  };
  try {
    const stream = await openai.responses.create({ ...request, stream: true });
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        text += event.delta;
        pushAnswerSoFar();
      } else if (event.type === "response.failed" || event.type === "error") {
        throw new Error(event.response?.error?.message || event.message || "The model stopped with an error.");
      }
    }
    return text;
  } catch (error) {
    io.emit("analysis:update", latestAnalysis);
    throw error;
  }
}

/**
 * Runs the model for answer kind `kind` (coding or design) on `images` (sent in order, after the prompt) and makes the
 * result the live analysis.
 */
async function analyzeImages(kind, mimeType, images, prompt) {
  const answer = answerKind(kind);
  const imageParts = images.map((imageBytes) => ({
    type: "input_image",
    image_url: `data:${mimeType};base64,${imageBytes.toString("base64")}`,
  }));
  const outputText = await streamAnswerText(
    modelRequest(answer.systemPrompt, [{ type: "input_text", text: prompt }, ...imageParts], answer.format),
    answer.partialAnswer,
  );
  const analysis = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    kind,
    ...answer.normalize(parseModelOutput(outputText)),
  };
  liveScreens = { mimeType, images };
  commitAnalysis(analysis);
  return analysis;
}

app.post(
  "/api/analyze",
  requireThisMac,
  upload.single("screenshot"),
  requireScreenshot,
  requireOpenAI,
  jsonRoute("Failed to analyze screenshot.", async (req, res) => {
    res.json(await analyzeImages(CODING_KIND, req.file.mimetype, [req.file.buffer], req.body.prompt || DEFAULT_ANALYZE_PROMPT));
  }),
);

/** Answers with an analysis of kind `kind` of the latest frame of the screen shared by the Mac app. */
async function analyzeSharedScreen(res, kind, prompt) {
  // 503, not 400: right after a server restart the viewer can reconnect before the Mac's next frame
  // arrives, so the viewer retries this (see public/request-retry.js) instead of failing at once.
  if (!latestFrame) {
    return res.status(503).json({ error: NO_SHARED_SCREEN_MESSAGE });
  }
  return res.json(await analyzeImages(kind, FRAME_MIME_TYPE, [latestFrame], prompt));
}

/**
 * Answers with an analysis of kind `kind` of every saved screen together. On success those screens are dropped;
 * screens saved while it ran are kept (by identity, so a Discard and new Capture meanwhile keep the new one). On
 * failure all are kept.
 */
async function analyzeSavedScreens(res, kind, prompt) {
  const framesToAnalyze = capturedFrames;
  if (framesToAnalyze.length === 0) {
    return res.status(400).json({ error: NOTHING_CAPTURED_MESSAGE });
  }
  const analysis = await analyzeImages(kind, FRAME_MIME_TYPE, framesToAnalyze, prompt);
  setCapturedFrames(capturedFrames.filter((frame) => !framesToAnalyze.includes(frame)));
  return res.json(analysis);
}

/** The Design check prompt; a Design check that is live now is sent along, so the answer can say what changed. */
function designCheckPrompt(multiScreen) {
  return buildDesignCheckPrompt({ multiScreen, previous: previousDesignCheck(latestAnalysis) });
}

/** Analyzes the latest frame of the screen shared by the Mac app. */
app.post(
  "/api/analyze-screen",
  requireOpenAI,
  jsonRoute("Failed to analyze the shared screen.", (_req, res) => analyzeSharedScreen(res, CODING_KIND, DEFAULT_ANALYZE_PROMPT)),
);

/** The phone's Design check: the shared screen (a whiteboard such as draw.io, notes, the task) with the design prompt. */
app.post(
  "/api/design-check",
  requireOpenAI,
  jsonRoute("Failed to check the design on the shared screen.", (_req, res) =>
    analyzeSharedScreen(res, DESIGN_KIND, designCheckPrompt(false)),
  ),
);

/**
 * Saves the live frame as the next piece of a long question. The same picture as the last saved one (Capture tapped
 * again before scrolling) is not saved twice; the reply says so with `saved: false`.
 */
app.post("/api/capture", (_req, res) => {
  // 503 like analyze-screen: right after a server restart the Mac's next frame may not have arrived yet.
  if (!latestFrame) {
    return res.status(503).json({ error: NO_SHARED_SCREEN_MESSAGE });
  }
  const lastCaptured = capturedFrames.at(-1);
  if (lastCaptured && lastCaptured.equals(latestFrame)) {
    return res.json({ count: capturedFrames.length, saved: false });
  }
  if (capturedFrames.length >= MAX_CAPTURED_FRAMES) {
    return res.status(409).json({ error: TOO_MANY_CAPTURES_MESSAGE });
  }
  setCapturedFrames([...capturedFrames, latestFrame]);
  return res.json({ count: capturedFrames.length, saved: true });
});

/** Analyzes every saved screen together as one question (see analyzeSavedScreens). */
app.post(
  "/api/analyze-captures",
  requireOpenAI,
  jsonRoute("Failed to analyze the saved screens.", (_req, res) => analyzeSavedScreens(res, CODING_KIND, MULTI_SCREEN_PROMPT)),
);

/** "Design check N screens": every saved screen together as one board, with the design prompt. */
app.post(
  "/api/design-check-captures",
  requireOpenAI,
  jsonRoute("Failed to check the design on the saved screens.", (_req, res) =>
    analyzeSavedScreens(res, DESIGN_KIND, designCheckPrompt(true)),
  ),
);

/** Forgets the saved screens on every viewer, to start a long question over. */
app.post("/api/captures/discard", (_req, res) => {
  setCapturedFrames([]);
  res.json({ count: 0 });
});

/**
 * Snapshot of the live analysis for improve/explain (a concurrent analyze may replace latestAnalysis while the model
 * runs), or null after replying why there is none. The Mac app sends the `id` of the answer its window shows, so it
 * is refused (before paying for a model call) when a phone cleared or replaced that answer.
 */
function analysisToWorkOn(req, res, action) {
  const current = latestAnalysis;
  if (!current.id) {
    res.status(400).json({ error: `No analysis to ${action} yet.` });
    return null;
  }
  const expectedId = req.body?.id;
  if (expectedId && expectedId !== current.id) {
    res.status(409).json({ error: ANSWER_REPLACED_MESSAGE });
    return null;
  }
  return current;
}

app.post(
  "/api/improve",
  express.json(),
  requireOpenAI,
  jsonRoute("Failed to improve solution.", async (req, res) => {
    const current = analysisToWorkOn(req, res, "improve");
    if (!current) {
      return;
    }

    // A design answer is stress-tested with the design prompt; code is improved as before.
    const answer = answerKind(current.kind);
    const completion = await openai.responses.create(
      modelRequest(answer.improveSystemPrompt, [
        { type: "input_text", text: answer.improvePrompt(current) },
      ], answer.improveFormat),
    );

    const parsed = parseModelOutput(completion.output_text, answer.pickFields(current));
    const committed = {
      id: current.id,
      createdAt: new Date().toISOString(),
      kind: current.kind,
      ...answer.normalize(answer.keepFromOriginal(parsed, current)),
    };
    // Only replace the live view if no newer analysis arrived meanwhile.
    if (latestAnalysis.id === current.id) {
      // The explanation described the code before this Improve.
      liveExplanation = { analysisId: null, text: "" };
      commitAnalysis(committed);
    }
    return res.json(committed);
  }),
);

/**
 * Clear: forgets the live analysis on every viewer, so a reconnect does not bring it back. An Improve still
 * running keeps it gone too: it only replaces the live analysis when that is still the one it improved.
 */
app.post("/api/clear", (_req, res) => {
  commitAnalysis(NO_ANALYSIS);
  res.json(NO_ANALYSIS);
});

/** The Mac app's Settings: model and reasoning effort for the phone and the Mac, saved across restarts. */
app.post("/api/settings", requireThisMac, express.json(), (req, res) => {
  const settings = validSettings(req.body);
  if (!settings) {
    return res.status(400).json({ error: "Pick a model and reasoning effort from the lists in Settings." });
  }
  saveSettings(SETTINGS_PATH, settings);
  aiSettings = settings;
  return res.json(aiSettings);
});

/** One JPEG frame from the Mac app's "Share to phone"; the app sends one whenever the screen changes. */
app.post(
  "/api/frame",
  requireThisMac,
  express.raw({ type: FRAME_MIME_TYPE, limit: MAX_FRAME_BYTES }),
  (req, res) => {
    // express.raw leaves the body unset for any other Content-Type.
    if (!isValidFrame(req.body)) {
      return res.status(400).json({ error: "Send one JPEG frame with Content-Type: image/jpeg." });
    }
    latestFrame = req.body;
    relayFrame();
    return res.status(204).end();
  },
);

/** The Mac app stopped sharing (toggle off or quit): clear the picture on every viewer. */
app.post("/api/frame/stop", requireThisMac, (_req, res) => {
  clearFrame();
  res.status(204).end();
});

/** Beginner walkthrough of the live analysis, as plain text (same prompt as the Mac app's "Explain simply"). */
app.post(
  "/api/explain",
  express.json(),
  requireOpenAI,
  jsonRoute("Failed to explain solution.", async (req, res) => {
    const current = analysisToWorkOn(req, res, "explain");
    if (!current) {
      return;
    }
    const explanation = await explanationOf(current);
    if (!explanation) {
      return res.status(502).json({ error: EMPTY_EXPLANATION_MESSAGE });
    }
    liveExplanation = { analysisId: current.id, text: explanation };
    return res.json({ id: current.id, explanation });
  }),
);

/** The simplest "try everything" version of the live answer's code. Only returned: the live analysis stays as it is. */
app.post(
  "/api/brute-force",
  express.json(),
  requireOpenAI,
  jsonRoute("Failed to write the brute-force version.", async (req, res) => {
    const current = analysisToWorkOn(req, res, "brute-force");
    if (!current) {
      return;
    }
    if (!canBruteForce(current)) {
      return res.status(400).json({ error: NO_CODE_TO_BRUTE_FORCE_MESSAGE });
    }
    const completion = await openai.responses.create(
      modelRequest(BRUTE_FORCE_SYSTEM_PROMPT, [{ type: "input_text", text: buildBruteForcePrompt(current) }], BRUTE_FORCE_FORMAT),
    );
    const bruteForce = parseBruteForce(completion.output_text);
    if (!bruteForce) {
      return res.status(502).json({ error: UNREADABLE_BRUTE_FORCE_MESSAGE });
    }
    return res.json({ id: current.id, bruteForce });
  }),
);

/** The model's beginner walkthrough of `analysis` (with its kind's explain prompt) as plain text; empty when none. */
async function explanationOf(analysis) {
  const answer = answerKind(analysis.kind);
  const completion = await openai.responses.create(
    modelRequest(answer.explainSystemPrompt, [{ type: "input_text", text: answer.explainPrompt(analysis) }]),
  );
  return stripInlineCodeMarks((completion.output_text || "").trim());
}

/**
 * Explains a task just saved without an explanation and adds it to the saved task. Runs after Save has answered;
 * every viewer is told the outcome ("saved:explained" { id, createdAt, explained, error? }), so the phone that saved
 * that version can say so. One request per answer version.
 */
function explainSavedTask(analysis) {
  const version = `${analysis.id} ${analysis.createdAt}`;
  if (savedExplanationsInProgress.has(version)) {
    return;
  }
  savedExplanationsInProgress.add(version);
  explanationOf(analysis)
    .then((explanation) => storeSavedExplanation(analysis, explanation))
    .catch((error) => {
      console.error("Failed to explain the saved task:", error);
      io.emit("saved:explained", { id: analysis.id, createdAt: analysis.createdAt, explained: false, error: error.message });
    })
    .finally(() => savedExplanationsInProgress.delete(version));
}

/**
 * Keeps the explanation for a later Save of the same answer and adds it to the saved task, if that is unchanged. An
 * explanation the person already got with Explain meanwhile is kept in both places.
 */
function storeSavedExplanation(analysis, explanation) {
  if (!explanation) {
    throw new Error(EMPTY_EXPLANATION_MESSAGE);
  }
  const isLiveVersion = latestAnalysis.id === analysis.id && latestAnalysis.createdAt === analysis.createdAt;
  if (isLiveVersion && liveExplanation.analysisId !== analysis.id) {
    liveExplanation = { analysisId: analysis.id, text: explanation };
  }
  if (!addExplanation(SAVED_TASKS_DIR, analysis.id, analysis.createdAt, explanation)) {
    throw new Error(SAVED_TASK_CHANGED_MESSAGE);
  }
  io.emit("saved:explained", { id: analysis.id, createdAt: analysis.createdAt, explained: true });
}

/**
 * The phone's Save button: keeps the live analysis with the screens it was made from and its explanation. Saving the
 * same answer again (after Improve or Explain) updates that saved task. An answer not explained yet is saved at once
 * and explained afterwards (`explaining: true`; see explainSavedTask). The reply's `createdAt` names the version saved.
 */
app.post(
  "/api/saved",
  express.json(),
  jsonRoute("Failed to save the task.", async (req, res) => {
    const current = analysisToWorkOn(req, res, "save");
    if (!current) {
      return;
    }
    const screens = liveScreens.images.map((bytes) => ({ mimeType: liveScreens.mimeType, bytes }));
    const explanation = liveExplanation.analysisId === current.id ? liveExplanation.text : "";
    const savedFields = answerKind(current.kind).savedFields(current);
    const task = { id: current.id, createdAt: current.createdAt, kind: current.kind, ...savedFields, explanation };
    const { updated } = saveTask(SAVED_TASKS_DIR, task, screens);
    const explaining = explanation === "";
    if (explaining) {
      explainSavedTask(current);
    }
    res.json({ id: current.id, createdAt: current.createdAt, updated, explaining });
  }),
);

// Browsing and deleting saved tasks is for the Mac app's History only; phones on the Wi-Fi can only save.
app.get("/api/saved", requireThisMac, (_req, res) => {
  res.json({ tasks: listTasks(SAVED_TASKS_DIR) });
});

app.get("/api/saved/:id", requireThisMac, (req, res) => {
  const task = readTask(SAVED_TASKS_DIR, req.params.id);
  if (!task) {
    return res.status(404).json({ error: SAVED_TASK_NOT_FOUND_MESSAGE });
  }
  return res.json(task);
});

app.get("/api/saved/:id/screens/:number", requireThisMac, (req, res) => {
  const screen = screenFile(SAVED_TASKS_DIR, req.params.id, Number(req.params.number));
  if (!screen) {
    return res.status(404).json({ error: SAVED_TASK_NOT_FOUND_MESSAGE });
  }
  return res.type(screen.mimeType).sendFile(screen.path);
});

app.delete("/api/saved/:id", requireThisMac, (req, res) => {
  if (!deleteTask(SAVED_TASKS_DIR, req.params.id)) {
    return res.status(404).json({ error: SAVED_TASK_NOT_FOUND_MESSAGE });
  }
  return res.status(204).end();
});

// Turn upload errors (oversized / non-image screenshot, oversized frame) into JSON instead of Express's HTML pages.
app.use((error, _req, res, next) => {
  // express.raw / express.json body over its limit (a frame over MAX_FRAME_BYTES, an oversized settings body).
  if (error.type === "entity.too.large") {
    return res.status(413).json({ error: `Upload exceeds the ${Math.round(error.limit / 1024)} KB limit.` });
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    const message =
      error.code === "LIMIT_FILE_SIZE"
        ? `Screenshot exceeds ${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB.`
        : "Screenshot must be a PNG, JPEG, WebP, or GIF image.";
    return res.status(status).json({ error: message });
  }
  return next(error);
});

function startListening(port = DEFAULT_PORT, host = "0.0.0.0") {
  return new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => resolve({ port: boundPort(port) }));
  });
}

module.exports = {
  httpServer,
  io,
  startListening,
  parseModelOutput,
};

/** Prints where to open the viewer on the phone and how to share this Mac's screen. */
function announceStarted(port) {
  const [lanAddress] = lanAddresses();
  console.log("Interview Helper is running.");
  if (lanAddress) {
    announcePhoneHostName(port, lanAddress);
    console.log(`Phone:  ${hostWithPort(PHONE_HOST_NAME, port)}   (if that does not open: http://${hostWithPort(lanAddress, port)})`);
  } else {
    console.log("Phone:  not on Wi-Fi or Ethernet, so phones cannot reach this Mac yet. Connect and restart.");
  }
  console.log("Mac:    IH menu (top right) → Share to phone");
  console.log("If the phone cannot open it, allow Node through the firewall: System Settings → Network → Firewall.");
}

if (require.main === module) {
  startListening()
    .then(({ port }) => announceStarted(port))
    .catch((error) => {
      console.error("Failed to start server:", error);
      process.exit(1);
    });
}
