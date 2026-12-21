const answerEl = document.getElementById("answer");
const summaryEl = document.getElementById("summary");
const codeBlockEl = document.getElementById("codeBlock");
const codeGutterEl = document.getElementById("codeGutter");
const codeSnippetEl = document.getElementById("codeSnippet");
const complexityEl = document.getElementById("complexity");
/** The collapsed "approach" section: the answer's solution field, titled for the kind of task. */
const approachEl = document.getElementById("approach");
const approachTitleEl = document.getElementById("approachTitle");
const approachTextEl = document.getElementById("approachText");
const liveScreenEl = document.getElementById("liveScreen");
const liveStatusEl = document.getElementById("liveStatus");
const analyzeScreenBtn = document.getElementById("analyzeScreenBtn");
const analyzeStatusEl = document.getElementById("analyzeStatus");
const captureBtn = document.getElementById("captureBtn");
const capturesRowEl = document.getElementById("capturesRow");
const analyzeCapturesBtn = document.getElementById("analyzeCapturesBtn");
const discardCapturesBtn = document.getElementById("discardCapturesBtn");
const improveBtn = document.getElementById("improveBtn");
const clearBtn = document.getElementById("clearBtn");
const saveBtn = document.getElementById("saveBtn");
const explainBtn = document.getElementById("explainBtn");
const actionStatusEl = document.getElementById("actionStatus");
const explainedCardEl = document.getElementById("explainedCard");
const explainedEl = document.getElementById("explained");
const connectionStatusEl = document.getElementById("connectionStatus");
/** After this long without a new frame the picture is flagged as not live. */
const STALE_FRAME_MS = 5000;
const STALE_CHECK_INTERVAL_MS = 1000;
/** A phone that slept or left the browser this long may hold a dead connection; reconnect at once. */
const RECONNECT_AFTER_HIDDEN_MS = 5000;
/** Languages interview problems are written in; auto-detection only picks among these, so short snippets guess better. */
const CODE_LANGUAGES = ["python", "javascript", "typescript", "java", "cpp", "c", "csharp", "go", "kotlin", "swift", "ruby", "rust", "scala", "php", "sql"];
const SHARING_STOPPED_TEXT = "Sharing stopped on the Mac. Click IH → Share to phone there to see the screen again.";
/** Save while a new answer is still being written would keep the previous answer, not the one on screen. */
const ANSWER_NOT_FINISHED_TEXT = "Wait for the answer to finish, then Save.";
let shownAnalysisId = null;
/** The saved version ({ id, createdAt }) this phone is waiting to hear the explanation of, or null. */
let awaitedSavedVersion = null;
let liveFrameUrl = null;
let lastFrameAt = null;
let hiddenSince = null;
let socket = null;

/** Shows `code` like an editor: numbered lines and syntax colors (plain text if highlight.js did not load). */
function renderCode(rawCode) {
  // A trailing newline would number one more line than the block shows.
  const code = rawCode.trimEnd();
  codeBlockEl.hidden = !code;
  codeGutterEl.textContent = code.split("\n").map((_, index) => index + 1).join("\n");
  if (window.hljs) {
    // highlight.js escapes the code, so its HTML is safe to insert.
    codeSnippetEl.innerHTML = hljs.highlightAuto(code, CODE_LANGUAGES).value;
  } else {
    codeSnippetEl.textContent = code;
  }
}

/** Draws the Explain reply like the code block: step numbers in the gutter, labels in color, text wrapping. */
function renderExplanation(explanation) {
  const rows = ExplainFormat.explanationRows(explanation).map((row) => {
    const rowEl = document.createElement("div");
    rowEl.className = `explain-row is-${row.kind}`;
    const gutterEl = document.createElement("span");
    gutterEl.className = "explain-gutter";
    gutterEl.textContent = row.kind === "step" ? String(row.number) : "";
    const textEl = document.createElement("span");
    if (row.kind === "label") {
      const labelEl = document.createElement("strong");
      labelEl.className = "explain-label";
      labelEl.textContent = row.label;
      textEl.append(labelEl, " ");
    }
    textEl.append(row.text);
    rowEl.append(gutterEl, textEl);
    return rowEl;
  });
  explainedEl.replaceChildren(...rows);
}

/** "Time: …" and "Memory: …" on their own lines, leaving out whichever the model left empty. */
function complexityLine({ timeComplexity, spaceComplexity }) {
  return [timeComplexity && `Time: ${timeComplexity}`, spaceComplexity && `Memory: ${spaceComplexity}`]
    .filter(Boolean)
    .join("\n");
}

function renderAnalysis(data) {
  // The explanation belongs to one analysis; a different one hides it.
  if (data.id !== shownAnalysisId) {
    explainedCardEl.hidden = true;
  }
  shownAnalysisId = data.id || null;
  // Nothing to show before the first analysis (the server's placeholder has no id).
  answerEl.hidden = !shownAnalysisId;
  summaryEl.textContent = data.summary || "";
  renderCode(data.codeSnippet || "");
  const complexity = complexityLine(data);
  complexityEl.textContent = complexity;
  complexityEl.hidden = !complexity;
  approachEl.hidden = !data.solution;
  approachTitleEl.textContent = SectionTitles.approachTitle(data.detectedContentType);
  approachTextEl.textContent = data.solution || "";
}

/** Shows the newest shared-screen JPEG; the previous object URL is released so memory stays flat. */
function renderFrame(frame) {
  const nextUrl = URL.createObjectURL(new Blob([frame], { type: "image/jpeg" }));
  if (liveFrameUrl) {
    URL.revokeObjectURL(liveFrameUrl);
  }
  liveFrameUrl = nextUrl;
  liveScreenEl.src = nextUrl;
  liveScreenEl.hidden = false;
  lastFrameAt = Date.now();
  updateLiveStatus();
}

/** The Mac stopped sharing: drop the old picture so it is never mistaken for the current screen. */
function clearFrame() {
  // Nothing shown yet: keep the "Waiting for a shared screen" hint.
  if (lastFrameAt === null) {
    return;
  }
  if (liveFrameUrl) {
    URL.revokeObjectURL(liveFrameUrl);
  }
  liveFrameUrl = null;
  lastFrameAt = null;
  liveScreenEl.hidden = true;
  liveScreenEl.removeAttribute("src");
  liveStatusEl.textContent = SHARING_STOPPED_TEXT;
}

/** "Live · time" while frames keep coming; otherwise says how long the picture has been frozen. */
function updateLiveStatus() {
  if (lastFrameAt === null) {
    return;
  }
  const frameTime = new Date(lastFrameAt).toLocaleTimeString();
  const ageMs = Date.now() - lastFrameAt;
  if (ageMs <= STALE_FRAME_MS) {
    liveStatusEl.textContent = `Live · ${frameTime}`;
    return;
  }
  // Connected but no frame: the Mac app re-sends even a still screen every 2 s, so it has a problem (see its IH menu).
  const reason = socket && socket.connected ? "check the IH menu on the Mac" : "reconnecting";
  liveStatusEl.textContent = `No new frame for ${Math.round(ageMs / 1000)}s (${reason}) · last ${frameTime}`;
}

/**
 * The answer while the model is still writing it: the summary and code so far. The full answer replaces it when done
 * (analysis:update); until then it has no id, so Improve and Explain results for the old answer are not shown on it.
 */
function renderAnswerSoFar({ summary, codeSnippet }) {
  explainedCardEl.hidden = true;
  shownAnalysisId = null;
  answerEl.hidden = false;
  summaryEl.textContent = summary || "Writing the answer…";
  renderCode(codeSnippet || "");
  complexityEl.hidden = true;
  approachEl.hidden = true;
}

/** Shown only while offline: a healthy connection needs no line on a small screen. */
function showConnection(text, isOffline) {
  connectionStatusEl.textContent = text;
  connectionStatusEl.hidden = !isOffline;
}

/** Resolves true as soon as the socket is connected, or false after `timeoutMs`. */
function waitForConnection(timeoutMs) {
  if (socket.connected) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const onConnect = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      socket.off("connect", onConnect);
      resolve(false);
    }, timeoutMs);
    socket.once("connect", onConnect);
  });
}

/** One POST; a non-2xx reply becomes RequestRetry.HttpError with the server's message. */
async function postJSON(route, body) {
  const response = await fetch(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new RequestRetry.HttpError(response.status, payload.error || `Request failed (${response.status}).`);
  }
  return payload;
}

/**
 * POSTs `body` to `route` while `button` shows as busy, retrying network drops and temporary server errors
 * (see request-retry.js); `describeSuccess(payload)` returns the status line. Final errors show in `statusEl`.
 */
async function runAction({ button, statusEl, busyText, route, body = {} }, describeSuccess) {
  button.disabled = true;
  statusEl.textContent = busyText;
  try {
    const payload = await RequestRetry.withRetry(() => postJSON(route, body), {
      onRetry: (text) => {
        statusEl.textContent = text;
      },
      isOnline: () => socket.connected,
      waitForConnection,
    });
    statusEl.textContent = describeSuccess(payload);
  } catch (error) {
    statusEl.textContent = `Error: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

/** Shows a new analysis from Capture & analyze or Analyze N screens; returns the status line. */
function showNewAnalysis(payload) {
  renderAnalysis(payload);
  return "Done.";
}

function analyzeScreen() {
  const action = {
    button: analyzeScreenBtn,
    statusEl: analyzeStatusEl,
    busyText: "Analyzing the screen…",
    route: "/api/analyze-screen",
  };
  return runAction(action, showNewAnalysis);
}

function improveSolution() {
  const action = { button: improveBtn, statusEl: actionStatusEl, busyText: "Improving…", route: "/api/improve" };
  return runAction(action, (payload) => {
    // A newer capture may have replaced the one being improved; the server pushes the live view over the socket.
    if (payload.id !== shownAnalysisId) {
      return "Improved (a newer capture is shown).";
    }
    renderAnalysis(payload);
    return "Improved.";
  });
}

function explainSolution() {
  const action = { button: explainBtn, statusEl: actionStatusEl, busyText: "Explaining…", route: "/api/explain" };
  return runAction(action, (payload) => {
    if (payload.id !== shownAnalysisId) {
      return "Explained an older capture; tap again for the current one.";
    }
    renderExplanation(payload.explanation);
    explainedCardEl.hidden = false;
    explainedCardEl.scrollIntoView({ behavior: "smooth" });
    return "Explained below.";
  });
}

/** "Analyze N screens" and Discard appear only while screens are saved for a long question. */
function renderCaptureCount({ count }) {
  capturesRowEl.hidden = count === 0;
  analyzeCapturesBtn.textContent = CapturesFormat.analyzeCapturesLabel(count);
}

/** Saves the shared screen as the next piece of a long question (every phone is told the new count). */
function captureScreen() {
  const action = { button: captureBtn, statusEl: analyzeStatusEl, busyText: "Saving the screen…", route: "/api/capture" };
  return runAction(action, (payload) => {
    renderCaptureCount(payload);
    return CapturesFormat.captureResultText(payload);
  });
}

/** Analyzes every saved screen together as one question. */
function analyzeCaptures() {
  const action = {
    button: analyzeCapturesBtn,
    statusEl: analyzeStatusEl,
    busyText: "Analyzing the saved screens…",
    route: "/api/analyze-captures",
  };
  return runAction(action, showNewAnalysis);
}

/** Forgets the saved screens on every phone, to start a long question over. */
function discardCaptures() {
  const action = { button: discardCapturesBtn, statusEl: analyzeStatusEl, busyText: "Discarding…", route: "/api/captures/discard" };
  return runAction(action, (payload) => {
    renderCaptureCount(payload);
    return "";
  });
}

/** Keeps the answer on screen (with its screens and explanation) on the Mac; saving again updates that copy. */
function saveAnswer() {
  if (!shownAnalysisId) {
    actionStatusEl.textContent = ANSWER_NOT_FINISHED_TEXT;
    return;
  }
  const action = {
    button: saveBtn,
    statusEl: actionStatusEl,
    busyText: "Saving…",
    route: "/api/saved",
    body: { id: shownAnalysisId },
  };
  return runAction(action, (payload) => {
    awaitedSavedVersion = payload.explaining ? { id: payload.id, createdAt: payload.createdAt } : null;
    return SaveFormat.saveResultText(payload);
  });
}

/** Says whether the explanation of the version this phone saved was added; other phones and versions are ignored. */
function renderSavedExplained(outcome) {
  if (!awaitedSavedVersion || outcome.id !== awaitedSavedVersion.id || outcome.createdAt !== awaitedSavedVersion.createdAt) {
    return;
  }
  awaitedSavedVersion = null;
  actionStatusEl.textContent = SaveFormat.savedExplainedText(outcome);
}

/** Removes the answer on every phone (the server pushes the empty state to the others over the socket). */
function clearAnswer() {
  const action = { button: clearBtn, statusEl: actionStatusEl, busyText: "Clearing…", route: "/api/clear" };
  return runAction(action, (payload) => {
    renderAnalysis(payload);
    // "Done." under Capture & analyze described the answer that is now gone.
    analyzeStatusEl.textContent = "";
    return "";
  });
}

/** A dead connection after sleep can look alive for up to a minute; a fresh one resyncs everything at once. */
function reconnectAfterLongHide() {
  if (document.hidden) {
    hiddenSince = Date.now();
    return;
  }
  const hiddenForMs = hiddenSince === null ? 0 : Date.now() - hiddenSince;
  hiddenSince = null;
  if (hiddenForMs >= RECONNECT_AFTER_HIDDEN_MS) {
    socket.disconnect().connect();
  }
}

function connect() {
  // socket.io reconnects by itself (1s, then up to 5s between tries, forever); on every (re)connect the
  // server pushes the latest analysis and shared-screen frame, so the page resyncs with no reload.
  socket = io();
  socket.on("analysis:update", renderAnalysis);
  socket.on("analysis:partial", renderAnswerSoFar);
  socket.on("captures:update", renderCaptureCount);
  socket.on("saved:explained", renderSavedExplained);
  // Confirming each frame tells the server to send the next (newest) one, so frames never queue on slow Wi-Fi.
  socket.on("screen:frame", (frame, confirm) => {
    renderFrame(frame);
    confirm?.();
  });
  socket.on("screen:stop", clearFrame);
  socket.on("connect", () => showConnection("Connected", false));
  socket.on("disconnect", () => showConnection("Connection lost · reconnecting…", true));
  socket.on("connect_error", () => showConnection("Cannot reach the server · retrying…", true));
  document.addEventListener("visibilitychange", reconnectAfterLongHide);
  setInterval(updateLiveStatus, STALE_CHECK_INTERVAL_MS);
  analyzeScreenBtn.addEventListener("click", analyzeScreen);
  captureBtn.addEventListener("click", captureScreen);
  analyzeCapturesBtn.addEventListener("click", analyzeCaptures);
  discardCapturesBtn.addEventListener("click", discardCaptures);
  improveBtn.addEventListener("click", improveSolution);
  explainBtn.addEventListener("click", explainSolution);
  clearBtn.addEventListener("click", clearAnswer);
  saveBtn.addEventListener("click", saveAnswer);
}

connect();
