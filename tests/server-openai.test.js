// Drives /api/analyze, /api/analyze-screen, /api/improve and /api/explain end to end against a fake OpenAI Responses endpoint
// (the SDK honours OPENAI_BASE_URL), so model replies, races, and fallbacks are exercised for real.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const contract = require("../shared/analysis-contract.json");
const { createPollingClient } = require("./helpers/socket-polling");

const ANALYZE = "screen_analysis";
const IMPROVE = "screen_analysis_improved";
/** Explain asks for plain text, so its request has no text.format.name. */
const EXPLAIN = "plain_text";
const DESIGN_CHECK = "design_check";
const STRESS_TEST = "design_check_stress_test";
const BRUTE_FORCE = "brute_force";
/** Queued fake replies per request kind (text.format.name), so concurrent requests can't take each other's reply. */
const fakeReplies = { [ANALYZE]: [], [IMPROVE]: [], [EXPLAIN]: [], [DESIGN_CHECK]: [], [STRESS_TEST]: [], [BRUTE_FORCE]: [] };
const fakeRequests = [];
let fakeOpenAI;
let baseUrl = "";
let server;

/** A model reply with every schema field, in the contract's order (the order a streamed answer is written in). */
function analysisJSON(fields) {
  const empty = Object.fromEntries(contract.fields.map((field) => [field.key, ""]));
  return JSON.stringify({ ...empty, detectedContentType: "coding_problem", ...fields });
}

/** Waiting for a viewer event fails after this long instead of polling forever when the server never sends it. */
const VIEWER_EVENT_WAIT_MS = 10000;

/** Socket events ([name, payload]) a viewer receives until `lastEvent` arrives; throws if it does not arrive in time. */
async function viewerEventsUntil(client, sid, lastEvent) {
  const events = [];
  const deadline = Date.now() + VIEWER_EVENT_WAIT_MS;
  while (!events.some(([name]) => name === lastEvent)) {
    if (Date.now() > deadline) {
      throw new Error(`No "${lastEvent}" within ${VIEWER_EVENT_WAIT_MS} ms`);
    }
    const packets = await client.poll(sid);
    for (const packet of packets.filter((p) => p.startsWith("42["))) {
      events.push(JSON.parse(packet.slice(2)));
    }
  }
  return events;
}

/**
 * Queue the next fake model reply for one request kind: output text, optional delay, optional HTTP status. A streamed
 * request gets the text in `chunks` pieces, `chunkDelayMs` apart; `failAfterChunks` ends it with response.failed.
 */
function replyWith(kind, text, { delayMs = 0, status = 200, chunks = 3, chunkDelayMs = 0, failAfterChunks = null } = {}) {
  fakeReplies[kind].push({ text, delayMs, status, chunks, chunkDelayMs, failAfterChunks });
}

/** `text` cut into `count` pieces of about equal length. */
function splitText(text, count) {
  const size = Math.ceil(text.length / count) || 1;
  return Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));
}

/** Server-sent events like the Responses API with stream: true: text deltas, then completed (or failed). */
async function streamReply(res, reply) {
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const pieces = splitText(reply.text, reply.chunks);
  for (const [index, delta] of pieces.entries()) {
    if (reply.failAfterChunks === index) {
      send({ type: "response.failed", response: { ...responsesBody(""), status: "failed", error: { message: "model failed" } } });
      return res.end();
    }
    send({ type: "response.output_text.delta", delta });
    await new Promise((resolve) => setTimeout(resolve, reply.chunkDelayMs));
  }
  send({ type: "response.completed", response: responsesBody(reply.text) });
  return res.end();
}

function responsesBody(text) {
  return {
    id: "resp_test",
    object: "response",
    status: "completed",
    output: [
      {
        type: "message",
        id: "msg_test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
  };
}

function startFakeOpenAI() {
  fakeOpenAI = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const request = JSON.parse(raw);
      fakeRequests.push(request);
      const queue = fakeReplies[request.text?.format?.name ?? EXPLAIN];
      const reply = queue.shift() || { text: analysisJSON({ summary: "unscripted reply" }), delayMs: 0, status: 200 };
      setTimeout(() => {
        if (request.stream && reply.status === 200) {
          return streamReply(res, { chunks: 3, chunkDelayMs: 0, failAfterChunks: null, ...reply });
        }
        res.writeHead(reply.status, { "content-type": "application/json" });
        const body = reply.status === 200 ? responsesBody(reply.text) : { error: { message: reply.text } };
        res.end(JSON.stringify(body));
      }, reply.delayMs);
    });
  });
  return new Promise((resolve) => fakeOpenAI.listen(0, "127.0.0.1", resolve));
}

async function analyze({ question, prompt } = {}) {
  const form = new FormData();
  if (question !== undefined) {
    form.append("question", question);
  }
  if (prompt !== undefined) {
    form.append("prompt", prompt);
  }
  form.append("screenshot", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), "c.png");
  const response = await fetch(`${baseUrl}/api/analyze`, { method: "POST", body: form });
  return { status: response.status, body: await response.json() };
}

async function postJSON(route, payload = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
}

const analyzeScreen = (payload) => postJSON("/api/analyze-screen", payload);
const explain = () => postJSON("/api/explain");

/** Shares one frame the way the Mac app's "Share to phone" does; returns a function that stops sharing. */
async function shareFrame(frame) {
  await fetch(`${baseUrl}/api/frame`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: frame });
  return () => fetch(`${baseUrl}/api/frame/stop`, { method: "POST" });
}

/** Text parts of the user message of a captured model request. */
function userText(request) {
  return request.input[1].content.find((part) => part.type === "input_text").text;
}

async function improve() {
  const response = await fetch(`${baseUrl}/api/improve`, { method: "POST" });
  return { status: response.status, body: await response.json() };
}

const bruteForce = (payload) => postJSON("/api/brute-force", payload);

const capture = () => postJSON("/api/capture");
const analyzeCaptures = () => postJSON("/api/analyze-captures");
const discardCaptures = () => postJSON("/api/captures/discard");

/** Shares `frame` and saves it as the next piece of a long question, as the phone's Capture button does. */
async function captureFrame(frame) {
  await shareFrame(frame);
  return capture();
}

/** Image URLs of a captured model request, in the order they were sent. */
function sentImages(request) {
  return request.input[1].content.filter((part) => part.type === "input_image").map((part) => part.image_url);
}

function jpegDataUrl(frame) {
  return `data:image/jpeg;base64,${frame.toString("base64")}`;
}

/** The count in the last "captures:update" a viewer received, once one arrives. */
async function nextCaptureCount(client, sid) {
  const events = await viewerEventsUntil(client, sid, "captures:update");
  return events.filter(([name]) => name === "captures:update").at(-1)[1].count;
}

async function latest() {
  return (await fetch(`${baseUrl}/api/latest`)).json();
}

test.before(async () => {
  // Many tests make OpenAI fail on purpose; the server logs each failure (see "a failed request is logged").
  test.mock.method(console, "error", () => {});
  await startFakeOpenAI();
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${fakeOpenAI.address().port}/v1`;
  process.env.OPENAI_API_KEY = "test-key";
  server = require("../server");
  const { port } = await server.startListening(0, "127.0.0.1");
  baseUrl = `http://127.0.0.1:${port}`;
});

test.beforeEach(() => {
  for (const queue of Object.values(fakeReplies)) {
    queue.length = 0;
  }
});

// These run first, before any analysis exists or any frame is shared.
test("explain before any analysis answers 400", async () => {
  const { status, body } = await explain();
  assert.equal(status, 400);
  assert.match(body.error, /No analysis to explain/);
});

test("brute force before any analysis answers 400", async () => {
  const { status, body } = await bruteForce();
  assert.deepEqual([status, body.error], [400, "No analysis to brute-force yet."]);
});

test("analyze-screen before any frame is shared answers a retryable 503", async () => {
  const { status } = await analyzeScreen();
  assert.equal(status, 503);
});

test("analyze-screen before any frame is shared says how to start sharing", async () => {
  const { body } = await analyzeScreen();
  assert.match(body.error, /Share to phone/);
});

test("capture before any frame is shared answers a retryable 503 that says how to start sharing", async () => {
  const { status, body } = await capture();
  assert.deepEqual([status, /Share to phone/.test(body.error)], [503, true]);
});

test.after(async () => {
  await new Promise((resolve) => server.httpServer.close(resolve));
  await new Promise((resolve) => fakeOpenAI.close(resolve));
});

test("analyze sends the contract default model until Settings picks one", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze();
  assert.equal(fakeRequests.at(-1).model, contract.defaultModel);
});

test("every model request uses low reasoning effort by default", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze();
  assert.deepEqual(fakeRequests.at(-1).reasoning, { effort: "low" });
});

/** Saves model settings the way the Mac app's Settings window does. */
function saveAISettings(settings) {
  return postJSON("/api/settings", settings);
}

const DEFAULT_AI_SETTINGS = { model: contract.defaultModel, reasoningEffort: contract.defaultReasoningEffort };

test("a model chosen in the Mac app is used for the next phone request", async (t) => {
  t.after(() => saveAISettings(DEFAULT_AI_SETTINGS));
  await saveAISettings({ model: "gpt-6.2-sol", reasoningEffort: "low" });
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  assert.equal(fakeRequests.at(-1).model, "gpt-6.2-sol");
});

test("a reasoning effort chosen in the Mac app is used for the next request", async (t) => {
  t.after(() => saveAISettings(DEFAULT_AI_SETTINGS));
  await saveAISettings({ model: contract.defaultModel, reasoningEffort: "high" });
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  assert.deepEqual(fakeRequests.at(-1).reasoning, { effort: "high" });
});

test("saved settings are written to the settings file so a restart keeps them", async (t) => {
  t.after(() => saveAISettings(DEFAULT_AI_SETTINGS));
  await saveAISettings({ model: "gpt-6.1-terra", reasoningEffort: "medium" });
  const saved = JSON.parse(require("fs").readFileSync(process.env.SETTINGS_PATH, "utf8"));
  assert.deepEqual(saved, { model: "gpt-6.1-terra", reasoningEffort: "medium" });
});

test("a model that is not on the list is rejected and the current one kept", async () => {
  const { status } = await saveAISettings({ model: "gpt-4o", reasoningEffort: "low" });
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  assert.deepEqual([status, fakeRequests.at(-1).model], [400, contract.defaultModel]);
});

test("health reports the model and effort in use", async () => {
  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.deepEqual([health.model, health.reasoningEffort], [contract.defaultModel, contract.defaultReasoningEffort]);
});

test("analyze sends the contract system prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze();
  assert.equal(fakeRequests.at(-1).input[0].content, contract.systemPrompt);
});

test("analyze with a custom prompt sends it in place of the default prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze({ prompt: "Solve the task on screen." });
  assert.equal(fakeRequests.at(-1).input[1].content[0].text, "Solve the task on screen.");
});

// The contract system prompt carries the Python default (see analysis-schema.test.js), so a custom prompt keeps it.
test("analyze with a custom prompt still sends the contract system prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze({ prompt: "Solve the task on screen." });
  assert.equal(fakeRequests.at(-1).input[0].content, contract.systemPrompt);
});

test("analyze requests the strict schema with field descriptions", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s", question: "Two sum" }));
  await analyze();
  const schema = fakeRequests.at(-1).text.format.schema;
  assert.equal(schema.properties.codeSnippet.description, contract.fields.find((f) => f.key === "codeSnippet").description);
});

test("analyze strips markdown fences from the returned code", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "```java\nreturn new int[0];\n```" }));
  const { body } = await analyze();
  assert.equal(body.codeSnippet, "return new int[0];");
});

test("analyze-screen after sharing stops answers 503 instead of analyzing the old frame", async () => {
  const stopSharing = await shareFrame(Buffer.from([0xff, 0xd8, 3]));
  await stopSharing();
  const { status } = await analyzeScreen();
  assert.equal(status, 503);
});

test("a failed request is logged on the server", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  replyWith(ANALYZE, "Invalid schema", { status: 400 });
  await analyze();
  assert.match(String(logged.mock.calls.at(-1)?.arguments[0]), /^Failed to analyze screenshot\. POST \/api\/analyze:$/);
});

test("analyze surfaces an OpenAI error as JSON 500", async () => {
  replyWith(ANALYZE, "Invalid schema", { status: 400 });
  const { status, body } = await analyze();
  assert.equal(status, 500);
  assert.equal(body.error, "Failed to analyze screenshot.");
});

test("improve sends the improve prompt built from the current analysis", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "v1" }));
  await analyze();
  replyWith(IMPROVE, analysisJSON({ question: "Two sum", codeSnippet: "v2" }));
  await improve();
  assert.match(fakeRequests.at(-1).input[1].content[0].text, /^Current codeSnippet: v1$/m);
});

test("improve uses the model's question when it provides one", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(IMPROVE, analysisJSON({ question: "Two sum (indices, exactly one answer)" }));
  const { body } = await improve();
  assert.equal(body.question, "Two sum (indices, exactly one answer)");
});

test("improve keeps the original question when the model leaves it empty", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(IMPROVE, analysisJSON({ summary: "better", question: "" }));
  const { body } = await improve();
  assert.equal(body.question, "Two sum");
});

test("improve falls back to the summary when both questions are empty", async () => {
  // Analyze already fills an empty question from the summary, so both are empty only when the summary is too.
  replyWith(ANALYZE, analysisJSON({ summary: "", question: "" }));
  await analyze();
  replyWith(IMPROVE, analysisJSON({ summary: "better", question: "" }));
  const { body } = await improve();
  assert.equal(body.question, "better");
});

test("improve keeps the previous code when the model output is not JSON", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "keep me" }));
  await analyze();
  replyWith(IMPROVE, "not json at all");
  const { body } = await improve();
  assert.equal(body.codeSnippet, "keep me");
});

test("analysis responses carry no raw model payload", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  const analyzed = (await analyze()).body;
  replyWith(IMPROVE, "not json");
  const improved = (await improve()).body;
  assert.equal(analyzed.raw, undefined);
  assert.equal(improved.raw, undefined);
});

test("improve finishing after a newer analyze does not replace the live analysis", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Old problem" }));
  const old = (await analyze()).body;
  replyWith(IMPROVE, analysisJSON({ question: "Old problem", codeSnippet: "improved" }), { delayMs: 300 });
  const pendingImprove = improve();
  await new Promise((resolve) => setTimeout(resolve, 50));
  replyWith(ANALYZE, analysisJSON({ question: "New problem" }));
  const newer = (await analyze()).body;
  const improved = (await pendingImprove).body;

  assert.equal(improved.id, old.id);
  assert.equal((await latest()).id, newer.id);
});

test("clear removes the live analysis", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();

  await postJSON("/api/clear");

  assert.equal((await latest()).id, null);
});

test("clear pushes the empty state to connected viewers", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  const client = createPollingClient(baseUrl);
  const viewer = await client.connect();

  await postJSON("/api/clear");

  const pushed = (await client.poll(viewer.sid)).find((packet) => packet.includes("analysis:update"));
  assert.equal(JSON.parse(pushed.slice(pushed.indexOf("[")))[1].id, null);
});

test("improve finishing after clear does not bring the answer back", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(IMPROVE, analysisJSON({ question: "Two sum", codeSnippet: "improved" }), { delayMs: 300 });
  const pendingImprove = improve();
  await new Promise((resolve) => setTimeout(resolve, 50));

  await postJSON("/api/clear");
  await pendingImprove;

  assert.equal((await latest()).id, null);
});

test("improve with the id of the live answer (as the Mac app sends) improves it", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  const analyzed = (await analyze()).body;
  replyWith(IMPROVE, analysisJSON({ question: "Two sum", codeSnippet: "better" }));
  const { status, body } = await postJSON("/api/improve", { id: analyzed.id });
  assert.deepEqual([status, body.codeSnippet], [200, "better"]);
});

test("improve for an answer that is no longer live is refused before calling the model", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  const requestsBefore = fakeRequests.length;
  const { status } = await postJSON("/api/improve", { id: "an-older-answer" });
  assert.deepEqual([status, fakeRequests.length], [409, requestsBefore]);
});

test("explain for an answer that is no longer live is refused with a message saying to capture again", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  const { status, body } = await postJSON("/api/explain", { id: "an-older-answer" });
  assert.deepEqual([status, /Capture again/.test(body.error)], [409, true]);
});

test("an oversized settings body is refused with JSON 413", async () => {
  const { status, body } = await postJSON("/api/settings", { model: "x".repeat(200 * 1024), reasoningEffort: "low" });
  assert.deepEqual([status, /exceeds/.test(body.error)], [413, true]);
});

test("analyze sends exactly the default prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  assert.equal(userText(fakeRequests.at(-1)), contract.defaultAnalyzePrompt.join("\n"));
});

test("analyze-screen sends the latest shared frame as a JPEG image", async () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 42]);
  await shareFrame(frame);
  replyWith(ANALYZE, analysisJSON({ question: "From the screen" }));
  await analyzeScreen();
  const image = fakeRequests.at(-1).input[1].content.find((part) => part.type === "input_image");
  assert.equal(image.image_url, `data:image/jpeg;base64,${frame.toString("base64")}`);
});

test("analyze-screen sends the frame from the Mac app's Share to phone", async () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 43]);
  await fetch(`${baseUrl}/api/frame`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: frame });
  replyWith(ANALYZE, analysisJSON({ question: "From the app" }));
  await analyzeScreen();
  const image = fakeRequests.at(-1).input[1].content.find((part) => part.type === "input_image");
  assert.equal(image.image_url, `data:image/jpeg;base64,${frame.toString("base64")}`);
});

test("analyze-screen makes its result the live analysis", async () => {
  await shareFrame(Buffer.from([0xff, 0xd8, 1]));
  replyWith(ANALYZE, analysisJSON({ question: "Live screen problem" }));
  const { body } = await analyzeScreen();
  assert.equal((await latest()).id, body.id);
});

test("analyze-screen sends exactly the default prompt", async () => {
  await shareFrame(Buffer.from([0xff, 0xd8, 2]));
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  await analyzeScreen();
  assert.equal(userText(fakeRequests.at(-1)), contract.defaultAnalyzePrompt.join("\n"));
});

test("explain sends the contract explain system prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "return 1" }));
  await analyze();
  replyWith(EXPLAIN, "1. The idea: ...");
  await explain();
  assert.equal(fakeRequests.at(-1).input[0].content, contract.explainSystemPrompt);
});

test("explain asks for plain text, not the analysis schema", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(EXPLAIN, "1. The idea: ...");
  await explain();
  assert.equal(fakeRequests.at(-1).text, undefined);
});

test("explain sends the current code in the explain prompt", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "return 42" }));
  await analyze();
  replyWith(EXPLAIN, "1. The idea: ...");
  await explain();
  assert.match(userText(fakeRequests.at(-1)), /^Current codeSnippet: return 42$/m);
});

test("explain returns the trimmed explanation with the analysis id", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  const analyzed = (await analyze()).body;
  replyWith(EXPLAIN, "  1. The idea: use a map.  \n");
  const { body } = await explain();
  assert.deepEqual(body, { id: analyzed.id, explanation: "1. The idea: use a map." });
});

test("explain drops backticks around code names", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(EXPLAIN, "Idea: `seen` remembers numbers.");
  const { body } = await explain();
  assert.equal(body.explanation, "Idea: seen remembers numbers.");
});

test("analyze drops backticks in text fields and keeps the code as written", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "Use `seen`.", codeSnippet: "x = `y`" }));
  const { body } = await analyze();
  assert.deepEqual([body.summary, body.codeSnippet], ["Use seen.", "x = `y`"]);
});

test("explain answers 502 when the model returns empty text", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(EXPLAIN, "   ");
  const { status } = await explain();
  assert.equal(status, 502);
});

test("explain surfaces an OpenAI error as JSON 500", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  replyWith(EXPLAIN, "boom", { status: 400 });
  const { status, body } = await explain();
  assert.equal(status, 500);
  assert.equal(body.error, "Failed to explain solution.");
});

// The OpenAI SDK retries 408/429/5xx and dropped connections itself (maxRetries 2, with backoff).
test("analyze still succeeds when OpenAI answers 503 once", async () => {
  replyWith(ANALYZE, "overloaded", { status: 503 });
  replyWith(ANALYZE, analysisJSON({ question: "After a hiccup" }));
  const { status, body } = await analyze();
  assert.equal(status, 200);
  assert.equal(body.question, "After a hiccup");
});

test("analyze does not retry a permanent OpenAI 400", async () => {
  const before = fakeRequests.length;
  replyWith(ANALYZE, "bad request", { status: 400 });
  const { status } = await analyze();
  assert.equal(status, 500);
  assert.equal(fakeRequests.length - before, 1);
});

test("analyze asks OpenAI to stream the answer", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "s" }));
  await analyze();
  assert.equal(fakeRequests.at(-1).stream, true);
});

test("while the answer is written, viewers get the summary and code so far before the full answer", async () => {
  const client = createPollingClient(baseUrl);
  const viewer = await client.connect();
  replyWith(ANALYZE, analysisJSON({ summary: "Use a map", codeSnippet: "seen = {}\nreturn seen" }), {
    chunks: 8,
    chunkDelayMs: 200,
  });

  const [events] = await Promise.all([viewerEventsUntil(client, viewer.sid, "analysis:update"), analyze()]);

  const partials = events.filter(([name]) => name === "analysis:partial").map(([, answer]) => answer);
  assert.ok(partials.length >= 2, `expected several partial answers, got ${partials.length}`);
  assert.ok(partials.some((answer) => answer.summary === "Use a map" && answer.codeSnippet.startsWith("seen")));
  assert.deepEqual(Object.keys(partials[0]).sort(), ["codeSnippet", "summary"]);
});

test("a stream that fails midway puts viewers back on the live answer", async () => {
  replyWith(ANALYZE, analysisJSON({ summary: "Live one" }));
  const live = (await analyze()).body;
  const client = createPollingClient(baseUrl);
  const viewer = await client.connect();
  replyWith(ANALYZE, analysisJSON({ summary: "Never finished", codeSnippet: "x = 1" }), {
    chunks: 6,
    chunkDelayMs: 200,
    failAfterChunks: 4,
  });

  const [events, { status }] = await Promise.all([
    viewerEventsUntil(client, viewer.sid, "analysis:partial").then(async (seen) => [
      ...seen,
      ...(await viewerEventsUntil(client, viewer.sid, "analysis:update")),
    ]),
    analyze(),
  ]);

  assert.equal(status, 500);
  assert.equal(events.filter(([name]) => name === "analysis:update").at(-1)[1].id, live.id);
});

// Long questions: several screens saved with Capture, then analyzed together.
test("capture saves the shared screen and answers the count", async () => {
  await discardCaptures();
  const { status, body } = await captureFrame(Buffer.from([0xff, 0xd8, 0xc1]));
  assert.deepEqual([status, body], [200, { count: 1, saved: true }]);
});

test("capturing again before the screen changes does not save a copy", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xc2]));
  const { body } = await capture();
  assert.deepEqual(body, { count: 1, saved: false });
});

test("the same screen can be saved again after discarding", async () => {
  const frame = Buffer.from([0xff, 0xd8, 0xc3]);
  await captureFrame(frame);
  await discardCaptures();
  const { body } = await capture();
  assert.deepEqual(body, { count: 1, saved: true });
});

test("capture refuses a seventh screen with 409 and keeps the six", async () => {
  await discardCaptures();
  for (let index = 0; index < 6; index += 1) {
    await captureFrame(Buffer.from([0xff, 0xd8, 0xd0, index]));
  }
  const { status, body } = await captureFrame(Buffer.from([0xff, 0xd8, 0xd0, 6]));
  assert.deepEqual([status, /Up to 6 screens/.test(body.error)], [409, true]);
});

test("a refused seventh screen is not sent with the others", async () => {
  await discardCaptures();
  for (let index = 0; index < 7; index += 1) {
    await captureFrame(Buffer.from([0xff, 0xd8, 0xd1, index]));
  }
  replyWith(ANALYZE, analysisJSON({ question: "Long" }));
  await analyzeCaptures();
  assert.equal(sentImages(fakeRequests.at(-1)).length, 6);
});

test("analyze-captures with nothing saved answers 400 that says to tap Capture", async () => {
  await discardCaptures();
  const { status, body } = await analyzeCaptures();
  assert.deepEqual([status, /Capture/.test(body.error)], [400, true]);
});

test("analyze-captures sends every saved screen in the order it was captured", async () => {
  await discardCaptures();
  const frames = [Buffer.from([0xff, 0xd8, 0xc4]), Buffer.from([0xff, 0xd8, 0xc5]), Buffer.from([0xff, 0xd8, 0xc6])];
  for (const frame of frames) {
    await captureFrame(frame);
  }
  replyWith(ANALYZE, analysisJSON({ question: "Long question" }));
  await analyzeCaptures();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), frames.map(jpegDataUrl));
});

test("analyze-captures sends the multi-screen note and then the default prompt", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xc7]));
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  await analyzeCaptures();
  assert.equal(userText(fakeRequests.at(-1)), [contract.multiScreenNote, "", ...contract.defaultAnalyzePrompt].join("\n"));
});

test("analyze-captures makes its result the live analysis", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xc8]));
  replyWith(ANALYZE, analysisJSON({ question: "Long question" }));
  const { body } = await analyzeCaptures();
  assert.equal((await latest()).id, body.id);
});

test("a successful analyze-captures empties the saved screens", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xc9]));
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  await analyzeCaptures();
  assert.equal((await analyzeCaptures()).status, 400);
});

test("a failed analyze-captures keeps the saved screens so the phone can try again", async () => {
  await discardCaptures();
  const frames = [Buffer.from([0xff, 0xd8, 0xca]), Buffer.from([0xff, 0xd8, 0xcb])];
  for (const frame of frames) {
    await captureFrame(frame);
  }
  replyWith(ANALYZE, "bad request", { status: 400 });
  await analyzeCaptures();
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  const retry = await analyzeCaptures();
  // The status matters too: a 400 here would leave the failed request (which also had both screens) as the last one.
  assert.deepEqual([retry.status, sentImages(fakeRequests.at(-1))], [200, frames.map(jpegDataUrl)]);
});

test("a screen captured while the saved ones are analyzed is kept for the next analysis", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xcc]));
  replyWith(ANALYZE, analysisJSON({ question: "First" }), { delayMs: 300 });
  const running = analyzeCaptures();
  const capturedMeanwhile = Buffer.from([0xff, 0xd8, 0xcd]);
  await captureFrame(capturedMeanwhile);
  await running;
  replyWith(ANALYZE, analysisJSON({ question: "Second" }));
  await analyzeCaptures();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(capturedMeanwhile)]);
});

test("discarding and capturing while the saved ones are analyzed keeps the new screen", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xce]));
  await captureFrame(Buffer.from([0xff, 0xd8, 0xcf]));
  replyWith(ANALYZE, analysisJSON({ question: "First" }), { delayMs: 300 });
  const running = analyzeCaptures();
  await discardCaptures();
  const capturedAfterDiscard = Buffer.from([0xff, 0xd8, 0xe0]);
  await captureFrame(capturedAfterDiscard);
  await running;
  replyWith(ANALYZE, analysisJSON({ question: "Second" }));
  await analyzeCaptures();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(capturedAfterDiscard)]);
});

test("discard empties the saved screens", async () => {
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe1]));
  await discardCaptures();
  assert.equal((await analyzeCaptures()).status, 400);
});

test("saved screens are kept when sharing stops", async () => {
  await discardCaptures();
  const frame = Buffer.from([0xff, 0xd8, 0xe2]);
  const stopSharing = await shareFrame(frame);
  await capture();
  await stopSharing();
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  await analyzeCaptures();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(frame)]);
});

test("Capture & analyze sends only the live screen while screens are saved", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe3]));
  const live = Buffer.from([0xff, 0xd8, 0xe4]);
  await shareFrame(live);
  replyWith(ANALYZE, analysisJSON({ question: "One screen" }));
  await analyzeScreen();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(live)]);
});

test("Capture & analyze leaves the saved screens for Analyze N screens", async () => {
  await discardCaptures();
  const saved = Buffer.from([0xff, 0xd8, 0xeb]);
  await captureFrame(saved);
  await shareFrame(Buffer.from([0xff, 0xd8, 0xec]));
  replyWith(ANALYZE, analysisJSON({ question: "One screen" }));
  await analyzeScreen();
  replyWith(ANALYZE, analysisJSON({ question: "Long" }));
  await analyzeCaptures();
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(saved)]);
});

test("analyze sends the uploaded screenshot as exactly one image", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum" }));
  await analyze();
  assert.equal(sentImages(fakeRequests.at(-1)).length, 1);
});

test("clearing the answer leaves the saved screens alone", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe5]));
  await postJSON("/api/clear");
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  assert.equal((await analyzeCaptures()).status, 200);
});

test("every viewer is told the new count when a screen is saved", async () => {
  await discardCaptures();
  const client = createPollingClient(baseUrl);
  const viewer = await client.connectViewer();
  await shareFrame(Buffer.from([0xff, 0xd8, 0xe6]));
  await capture();
  assert.equal(await nextCaptureCount(client, viewer.sid), 1);
});

test("every viewer is told the count is 0 after discard", async () => {
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe7]));
  const client = createPollingClient(baseUrl);
  const viewer = await client.connectViewer();
  await discardCaptures();
  assert.equal(await nextCaptureCount(client, viewer.sid), 0);
});

test("every viewer is told the count is 0 after the saved screens are analyzed", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe8]));
  const client = createPollingClient(baseUrl);
  const viewer = await client.connectViewer();
  replyWith(ANALYZE, analysisJSON({ question: "Q" }));
  await analyzeCaptures();
  assert.equal(await nextCaptureCount(client, viewer.sid), 0);
});

test("a viewer that connects is told how many screens are saved", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xe9]));
  await captureFrame(Buffer.from([0xff, 0xd8, 0xea]));
  const { packets } = await createPollingClient(baseUrl).connect();
  const countEvent = packets.find((packet) => packet.startsWith('42["captures:update"'));
  assert.equal(JSON.parse(countEvent.slice(2))[1].count, 2);
});

// Saved tasks: the phone's Save button keeps the live answer with its screens; the Mac app's History reads them.
const savedTasksDir = () => process.env.SAVED_TASKS_DIR;

/** The "saved:explained" a viewer gets for this saved version (id and createdAt), once it arrives. */
async function savedExplainedFor(client, sid, { id, createdAt }) {
  const isForVersion = ([name, payload]) => name === "saved:explained" && payload.id === id && payload.createdAt === createdAt;
  const events = [];
  while (!events.some(isForVersion)) {
    events.push(...(await viewerEventsUntil(client, sid, "saved:explained")));
  }
  return events.find(isForVersion)[1];
}

/**
 * Starts Save with a viewer listening. `settled` resolves with the "saved:explained" a viewer gets once the explanation
 * started for this saved version is stored or has failed, or with null when Save started none.
 */
async function startSave(payload) {
  const client = createPollingClient(baseUrl);
  const viewer = await client.connectViewer();
  const saved = await postJSON("/api/saved", payload);
  const outcome = saved.body.explaining ? savedExplainedFor(client, viewer.sid, saved.body) : Promise.resolve(null);
  return { ...saved, settled: outcome.finally(() => client.close(viewer.sid)) };
}

/** Saves and waits for the explanation it started, so that never takes a model reply queued by a later test. */
async function saveTask(payload) {
  const { settled, ...saved } = await startSave(payload);
  return { ...saved, explained: await settled };
}

/** How many explain requests the fake OpenAI has received so far. */
const explainRequestCount = () => fakeRequests.filter((request) => !request.text?.format?.name).length;

async function getJSON(route) {
  const response = await fetch(`${baseUrl}${route}`);
  return { status: response.status, body: await response.json() };
}

/** Analyzes `frame` with Capture & analyze, so it is the live answer with one screen. */
async function analyzeOneScreen(frame, fields = {}) {
  await shareFrame(frame);
  replyWith(ANALYZE, analysisJSON({ question: "Saved question", summary: "Saved summary", ...fields }));
  return (await analyzeScreen()).body;
}

test("save with no live answer answers 400 that says there is nothing to save", async () => {
  await postJSON("/api/clear");
  const { status, body } = await saveTask();
  assert.deepEqual([status, body.error], [400, "No analysis to save yet."]);
});

test("save of an answer that is no longer the live one answers 409", async () => {
  const older = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x50]));
  await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x51]));
  const { status } = await saveTask({ id: older.id });
  assert.equal(status, 409);
});

test("save answers the saved task's id", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x52]));
  const { body } = await saveTask({ id: live.id });
  assert.equal(body.id, live.id);
});

test("a saved task keeps the answer's fields", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x53]), { codeSnippet: "return 7" });
  await saveTask({ id: live.id });
  const { body } = await getJSON(`/api/saved/${live.id}`);
  assert.deepEqual([body.question, body.summary, body.codeSnippet], ["Saved question", "Saved summary", "return 7"]);
});

test("a saved task keeps the screen the AI saw", async () => {
  const frame = Buffer.from([0xff, 0xd8, 0x54]);
  const live = await analyzeOneScreen(frame);
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}/screens/1`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), frame);
});

test("a saved screen is served as a JPEG", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x55]));
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}/screens/1`);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
});

test("a task analyzed from saved screens keeps all of them in order", async () => {
  await discardCaptures();
  const frames = [Buffer.from([0xff, 0xd8, 0x56]), Buffer.from([0xff, 0xd8, 0x57])];
  for (const frame of frames) {
    await captureFrame(frame);
  }
  replyWith(ANALYZE, analysisJSON({ question: "Long" }));
  const live = (await analyzeCaptures()).body;
  await saveTask({ id: live.id });
  const second = await fetch(`${baseUrl}/api/saved/${live.id}/screens/2`);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), frames[1]);
});

test("a screenshot uploaded by the Mac app is saved as a PNG when it is one", async () => {
  replyWith(ANALYZE, analysisJSON({ question: "From the Mac" }));
  const live = (await analyze()).body;
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}/screens/1`);
  assert.equal(response.headers.get("content-type"), "image/png");
});

test("a saved task keeps the explanation shown for it", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x58]));
  replyWith(EXPLAIN, "Idea: remember numbers.");
  await explain();
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: remember numbers.");
});

test("a task saved before Explain gets its explanation after saving", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x59]));
  replyWith(EXPLAIN, "Idea: added after saving.");
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: added after saving.");
});

test("an explanation of an earlier answer is not saved with a newer one", async () => {
  await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5a]));
  replyWith(EXPLAIN, "Idea: about the old answer.");
  await explain();
  const newer = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5b]));
  replyWith(EXPLAIN, "Idea: about the newer answer.");
  await saveTask({ id: newer.id });
  assert.equal((await getJSON(`/api/saved/${newer.id}`)).body.explanation, "Idea: about the newer answer.");
});

test("an explanation of the code before Improve is not saved with the improved code", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5c]));
  replyWith(EXPLAIN, "Idea: about the code before Improve.");
  await explain();
  replyWith(IMPROVE, analysisJSON({ question: "Saved question", codeSnippet: "better" }));
  await improve();
  replyWith(EXPLAIN, "Idea: about the improved code.");
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: about the improved code.");
});

// The explanation is fetched after Save answers: Save stays instant and the task is kept even if explaining fails.

test("save answers before the explanation is ready", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x70]));
  replyWith(EXPLAIN, "Idea: ready later.", { delayMs: 300 });
  const { settled } = await startSave({ id: live.id });
  const rightAfterSave = (await getJSON(`/api/saved/${live.id}`)).body.explanation;
  await settled;
  assert.equal(rightAfterSave, "");
});

test("save names the version of the answer it saved", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7e]));
  replyWith(EXPLAIN, "Idea.");
  const { body } = await saveTask({ id: live.id });
  assert.equal(body.createdAt, live.createdAt);
});

test("save says it is explaining an answer that has no explanation yet", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x71]));
  replyWith(EXPLAIN, "Idea.");
  const { body } = await saveTask({ id: live.id });
  assert.equal(body.explaining, true);
});

test("viewers are told when the explanation was added to the saved task", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x72]));
  replyWith(EXPLAIN, "Idea.");
  const { explained } = await saveTask({ id: live.id });
  assert.deepEqual(explained, { id: live.id, createdAt: live.createdAt, explained: true });
});

test("an answer explained before Save is saved without another model call", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x73]));
  replyWith(EXPLAIN, "Idea: shown on the phone.");
  await explain();
  const before = explainRequestCount();
  await saveTask({ id: live.id });
  assert.equal(explainRequestCount(), before);
});

test("save does not say it is explaining an answer explained before", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x74]));
  replyWith(EXPLAIN, "Idea.");
  await explain();
  const { body } = await saveTask({ id: live.id });
  assert.equal(body.explaining, false);
});

test("saving again after the explanation was added makes no new model call", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x75]));
  replyWith(EXPLAIN, "Idea.");
  await saveTask({ id: live.id });
  const before = explainRequestCount();
  await saveTask({ id: live.id });
  assert.equal(explainRequestCount(), before);
});

test("saving again while the explanation is still being written makes no second model call", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x76]));
  replyWith(EXPLAIN, "Idea.", { delayMs: 300 });
  const before = explainRequestCount();
  const saves = await Promise.all([startSave({ id: live.id }), startSave({ id: live.id })]);
  await Promise.all(saves.map(({ settled }) => settled));
  assert.equal(explainRequestCount() - before, 1);
});

test("a failed explanation keeps the task saved", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x77]));
  // 400: the SDK does not retry it, so the test does not wait for retries.
  replyWith(EXPLAIN, "model refused", { status: 400 });
  await saveTask({ id: live.id });
  const { status, body } = await getJSON(`/api/saved/${live.id}`);
  assert.deepEqual([status, body.explanation], [200, ""]);
});

test("viewers are told when the explanation could not be fetched", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x78]));
  replyWith(EXPLAIN, "model refused", { status: 400 });
  const { explained } = await saveTask({ id: live.id });
  assert.deepEqual([explained.id, explained.explained, typeof explained.error], [live.id, false, "string"]);
});

test("an empty explanation is reported as not added", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x79]));
  replyWith(EXPLAIN, "   ");
  const { explained } = await saveTask({ id: live.id });
  assert.deepEqual([explained.explained, explained.error], [false, "The model returned an empty explanation. Try again."]);
});

test("a late explanation of the code before Improve does not replace the improved code's", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7a]));
  replyWith(EXPLAIN, "Idea: about the code before Improve.", { delayMs: 300 });
  replyWith(EXPLAIN, "Idea: about the improved code.");
  const first = await startSave({ id: live.id });
  replyWith(IMPROVE, analysisJSON({ question: "Saved question", codeSnippet: "better" }));
  await improve();
  await saveTask({ id: live.id });
  await first.settled;
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: about the improved code.");
});

test("a late explanation of the code before Improve is reported as not added", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7b]));
  replyWith(EXPLAIN, "Idea: about the code before Improve.", { delayMs: 300 });
  replyWith(EXPLAIN, "Idea: about the improved code.");
  const first = await startSave({ id: live.id });
  replyWith(IMPROVE, analysisJSON({ question: "Saved question", codeSnippet: "better" }));
  await improve();
  await saveTask({ id: live.id });
  assert.equal((await first.settled).explained, false);
});

test("a late explanation does not bring back a task deleted meanwhile", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7c]));
  replyWith(EXPLAIN, "Idea: too late.", { delayMs: 300 });
  const { settled } = await startSave({ id: live.id });
  await fetch(`${baseUrl}/api/saved/${live.id}`, { method: "DELETE" });
  await settled;
  assert.equal((await getJSON(`/api/saved/${live.id}`)).status, 404);
});

test("the explanation after saving sends the answer's text and no screenshot", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7f]));
  replyWith(EXPLAIN, "Idea.");
  await saveTask({ id: live.id });
  const explainRequest = fakeRequests.filter((request) => !request.text?.format?.name).at(-1);
  assert.deepEqual(explainRequest.input[1].content.map((part) => part.type), ["input_text"]);
});

test("a late explanation of the code before Improve is not kept for the next Save", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x80]));
  replyWith(EXPLAIN, "Idea: about the code before Improve.", { delayMs: 300 });
  const first = await startSave({ id: live.id });
  replyWith(IMPROVE, analysisJSON({ question: "Saved question", codeSnippet: "better" }));
  await improve();
  await first.settled;
  replyWith(EXPLAIN, "Idea: about the improved code.");
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: about the improved code.");
});

test("an explanation shown on the phone is not replaced by a late one from Save", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x81]));
  replyWith(EXPLAIN, "Idea: written after Save.", { delayMs: 300 });
  replyWith(EXPLAIN, "Idea: shown on the phone.");
  const first = await startSave({ id: live.id });
  await explain();
  await saveTask({ id: live.id });
  await first.settled;
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: shown on the phone.");
});

test("an explanation shown on the phone is the one a later Save keeps, even after a late one from Save", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x82]));
  replyWith(EXPLAIN, "Idea: written after Save.", { delayMs: 300 });
  replyWith(EXPLAIN, "Idea: shown on the phone.");
  const first = await startSave({ id: live.id });
  await explain();
  await first.settled;
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: shown on the phone.");
});

test("saving again keeps the explanation added after the first save", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x7d]));
  replyWith(EXPLAIN, "Idea: kept for the next Save.");
  await saveTask({ id: live.id });
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.explanation, "Idea: kept for the next Save.");
});

test("saving again after Improve updates the saved task with the improved code", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5d]));
  await saveTask({ id: live.id });
  replyWith(IMPROVE, analysisJSON({ question: "Saved question", codeSnippet: "improved code" }));
  await improve();
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.codeSnippet, "improved code");
});

test("saving again says the saved copy was updated", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5e]));
  await saveTask({ id: live.id });
  const { body } = await saveTask({ id: live.id });
  assert.equal(body.updated, true);
});

test("the list of saved tasks shows the newest first", async () => {
  const first = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x5f]));
  await saveTask({ id: first.id });
  const second = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x60]));
  await saveTask({ id: second.id });
  const { body } = await getJSON("/api/saved");
  assert.deepEqual(body.tasks.slice(0, 2).map((entry) => entry.id), [second.id, first.id]);
});

test("an unknown saved task answers 404", async () => {
  const { status } = await getJSON("/api/saved/0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69");
  assert.equal(status, 404);
});

test("a path-like saved task id answers 404", async () => {
  const { status } = await getJSON("/api/saved/..%2F..%2Fpackage.json");
  assert.equal(status, 404);
});

test("a screen number past the last one answers 404", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x61]));
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}/screens/2`);
  assert.equal(response.status, 404);
});

test("a screen number that is not a number answers 404", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x62]));
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}/screens/first`);
  assert.equal(response.status, 404);
});

test("deleting a saved task answers 204", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x63]));
  await saveTask({ id: live.id });
  const response = await fetch(`${baseUrl}/api/saved/${live.id}`, { method: "DELETE" });
  assert.equal(response.status, 204);
});

test("a deleted saved task is gone", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x64]));
  await saveTask({ id: live.id });
  await fetch(`${baseUrl}/api/saved/${live.id}`, { method: "DELETE" });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).status, 404);
});

test("deleting an unknown saved task answers 404", async () => {
  const response = await fetch(`${baseUrl}/api/saved/0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69`, { method: "DELETE" });
  assert.equal(response.status, 404);
});

test("save answers JSON 500 when the saved-tasks folder cannot be written", async (t) => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x65]));
  require("fs").mkdirSync(savedTasksDir(), { recursive: true });
  require("fs").chmodSync(savedTasksDir(), 0o500);
  t.after(() => require("fs").chmodSync(savedTasksDir(), 0o700));
  const { status, body } = await saveTask({ id: live.id });
  assert.deepEqual([status, body.error], [500, "Failed to save the task."]);
});

test("saved tasks are written to a readable folder in the saved-tasks folder", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x66]));
  await saveTask({ id: live.id });
  const folder = require("fs").readdirSync(savedTasksDir()).find((name) => name.endsWith(`_${live.id.slice(0, 8)}`));
  assert.ok(require("fs").existsSync(require("path").join(savedTasksDir(), folder, "task.json")));
});

// Design check: the phone's own button for system design on a whiteboard, with its own prompt and answer fields.
const design = contract.systemDesign;
const designCheck = () => postJSON("/api/design-check");
const designCheckCaptures = () => postJSON("/api/design-check-captures");

/** A Design check reply with every design field, in the contract's order (the order it is streamed in). */
function designJSON(fields) {
  const empty = Object.fromEntries(design.fields.map((field) => [field.key, ""]));
  return JSON.stringify({ ...empty, ...fields });
}

/** Shares `frame` and runs Design check on it with the model reply `fields`. */
async function checkDesignOf(frame, fields = {}) {
  await shareFrame(frame);
  replyWith(DESIGN_CHECK, designJSON({ seen: "Client → App → DB", summary: "Good start", question: "Design a URL shortener", ...fields }));
  return designCheck();
}

/** String properties of the Mac app's SavedTask, read from its Swift source, so this test follows that struct. */
function macSavedTaskStringFields() {
  const source = require("fs").readFileSync(
    require("path").join(__dirname, "..", "macos-native", "Sources", "InterviewHelperCore", "SavedTasks.swift"),
    "utf8",
  );
  const body = source.match(/public struct SavedTask: Decodable[^{]*\{([\s\S]*?)\n\}/)[1];
  return [...body.matchAll(/public let (\w+): String\n/g)].map((match) => match[1]);
}

test("design check after sharing stops answers 503 that says how to start sharing", async () => {
  const stopSharing = await shareFrame(Buffer.from([0xff, 0xd8, 0x90]));
  await stopSharing();
  const { status, body } = await designCheck();
  assert.deepEqual([status, /Share to phone/.test(body.error)], [503, true]);
});

test("design check sends the design system prompt", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x91]));
  assert.equal(fakeRequests.at(-1).input[0].content, design.systemPrompt);
});

test("design check asks for the strict design schema", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x92]));
  const { format } = fakeRequests.at(-1).text;
  assert.deepEqual([format.name, format.strict, format.schema.required], [DESIGN_CHECK, true, design.fields.map((f) => f.key)]);
});

test("design check sends the shared frame as its only image", async () => {
  const frame = Buffer.from([0xff, 0xd8, 0x93]);
  await checkDesignOf(frame);
  assert.deepEqual(sentImages(fakeRequests.at(-1)), [jpegDataUrl(frame)]);
});

test("design check answers a design answer with the fields the model wrote", async () => {
  const { body } = await checkDesignOf(Buffer.from([0xff, 0xd8, 0x94]), { issues: "DB: one copy only" });
  assert.deepEqual([body.kind, body.seen, body.issues, body.detectedContentType], ["design", "Client → App → DB", "DB: one copy only", "system_design"]);
});

test("design check keeps at most three Add next lines", async () => {
  const { body } = await checkDesignOf(Buffer.from([0xff, 0xd8, 0x95]), { addNext: "1. a\n2. b\n3. c\n4. d" });
  assert.equal(body.addNext, "1. a\n2. b\n3. c");
});

test("design check makes its answer the live one for every viewer", async () => {
  const { body } = await checkDesignOf(Buffer.from([0xff, 0xd8, 0x96]));
  assert.deepEqual([(await latest()).id, (await latest()).kind], [body.id, "design"]);
});

test("design check while a coding answer is live sends exactly the design prompt, with no previous check", async () => {
  await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0x97]));
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x98]));
  assert.equal(userText(fakeRequests.at(-1)), design.analyzePrompt.join("\n"));
});

test("design check after Clear sends no previous check", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x99]));
  await postJSON("/api/clear");
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x9a]));
  assert.equal(userText(fakeRequests.at(-1)), design.analyzePrompt.join("\n"));
});

test("design check while a design answer is live sends that check to compare with", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x9b]), { summary: "No cache yet", addNext: "1. Cache between App and DB" });
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0x9c]));
  const prompt = userText(fakeRequests.at(-1));
  assert.ok(prompt.includes(`${design.previousCheckNote}\nPrevious seen: Client → App → DB\nPrevious summary: No cache yet\nPrevious addNext: 1. Cache between App and DB`));
});

test("a non-JSON design reply is shown as the verdict of a design answer", async () => {
  await shareFrame(Buffer.from([0xff, 0xd8, 0x9d]));
  replyWith(DESIGN_CHECK, "The board is too small to read.");
  const { body } = await designCheck();
  assert.deepEqual([body.kind, body.summary, body.seen], ["design", "The board is too small to read.", ""]);
});

test("design check surfaces an OpenAI error as JSON 500 and keeps the live answer", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0x9e]))).body;
  replyWith(DESIGN_CHECK, "Invalid schema", { status: 400 });
  const { status, body } = await designCheck();
  assert.deepEqual([status, body.error, (await latest()).id], [500, "Failed to check the design on the shared screen.", live.id]);
});

test("while a design answer is written, viewers get I see, the verdict and Add next so far, marked as design", async () => {
  const client = createPollingClient(baseUrl);
  const viewer = await client.connect();
  await shareFrame(Buffer.from([0xff, 0xd8, 0x9f]));
  replyWith(DESIGN_CHECK, designJSON({ seen: "Client → App", summary: "Good start", addNext: "1. Cache", fullDesign: "x".repeat(200) }), {
    chunks: 8,
    chunkDelayMs: 200,
  });

  const [events] = await Promise.all([viewerEventsUntil(client, viewer.sid, "analysis:update"), designCheck()]);

  const partials = events.filter(([name]) => name === "analysis:partial").map(([, answer]) => answer);
  assert.deepEqual(Object.keys(partials[0]).sort(), ["addNext", "kind", "seen", "summary"]);
  assert.ok(partials.every((answer) => answer.kind === "design"));
});

test("design check of saved screens with nothing saved answers 400 that says to tap Capture", async () => {
  await discardCaptures();
  const { status, body } = await designCheckCaptures();
  assert.deepEqual([status, body.error], [400, "No saved screens yet. Tap Capture first."]);
});

test("design check of saved screens sends them all in order with the board note first", async () => {
  await discardCaptures();
  const first = Buffer.from([0xff, 0xd8, 0xa0]);
  const second = Buffer.from([0xff, 0xd8, 0xa1]);
  await captureFrame(first);
  await captureFrame(second);
  await postJSON("/api/clear");
  replyWith(DESIGN_CHECK, designJSON({ summary: "Whole board" }));
  await designCheckCaptures();
  const request = fakeRequests.at(-1);
  assert.deepEqual(
    [sentImages(request), userText(request)],
    [[jpegDataUrl(first), jpegDataUrl(second)], [design.multiScreenNote, "", ...design.analyzePrompt].join("\n")],
  );
});

test("a successful design check of saved screens empties them", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xa2]));
  replyWith(DESIGN_CHECK, designJSON({ summary: "s" }));
  await designCheckCaptures();
  assert.equal((await designCheckCaptures()).status, 400);
});

test("a failed design check of saved screens keeps them so the phone can try again", async () => {
  await discardCaptures();
  await captureFrame(Buffer.from([0xff, 0xd8, 0xa3]));
  replyWith(DESIGN_CHECK, "busy", { status: 400 });
  await designCheckCaptures();
  replyWith(DESIGN_CHECK, designJSON({ summary: "second try" }));
  const { status, body } = await designCheckCaptures();
  assert.deepEqual([status, body.summary], [200, "second try"]);
});

test("Capture & analyze after a design check still sends the coding prompt and schema", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0xa4]));
  replyWith(ANALYZE, analysisJSON({ summary: "s" }));
  await analyzeScreen();
  const request = fakeRequests.at(-1);
  assert.deepEqual([request.text.format.name, userText(request), request.input[0].content], [ANALYZE, contract.defaultAnalyzePrompt.join("\n"), contract.systemPrompt]);
});

test("a coding answer says it is a coding answer", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0xa5]));
  assert.equal(live.kind, "coding");
});

test("improve on a design answer runs the stress test with the design prompts", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0xa6]));
  replyWith(STRESS_TEST, designJSON({ summary: "Fails at 10x" }));
  await improve();
  const request = fakeRequests.at(-1);
  assert.deepEqual(
    [request.text.format.name, request.input[0].content, userText(request).startsWith(design.improveInstructions.join("\n"))],
    [STRESS_TEST, design.improveSystemPrompt, true],
  );
});

test("a stress test keeps the answer's id, kind and what was read from the board", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0xa7]))).body;
  replyWith(STRESS_TEST, designJSON({ summary: "Fails at 10x", seen: "" }));
  const { body } = await improve();
  assert.deepEqual([body.id, body.kind, body.seen, body.summary], [live.id, "design", "Client → App → DB", "Fails at 10x"]);
});

test("a stress test that is not JSON keeps the design and shows the text as the verdict", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0xa8]), { fullDesign: "Client → LB → App" });
  replyWith(STRESS_TEST, "not json");
  const { body } = await improve();
  assert.deepEqual([body.summary, body.fullDesign], ["not json", "Client → LB → App"]);
});

test("explain on a design answer uses the design explain prompts", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0xa9]));
  replyWith(EXPLAIN, "Idea: like a post office.");
  await explain();
  const request = fakeRequests.at(-1);
  assert.deepEqual(
    [request.input[0].content, userText(request).startsWith(design.explainInstructions.join("\n"))],
    [design.explainSystemPrompt, true],
  );
});

test("a saved design task keeps its kind and design fields", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0xaa]), { addNext: "1. Cache" })).body;
  replyWith(EXPLAIN, "Idea: like a post office.");
  await saveTask({ id: live.id });
  const { body } = await getJSON(`/api/saved/${live.id}`);
  assert.deepEqual([body.kind, body.seen, body.addNext], ["design", "Client → App → DB", "1. Cache"]);
});

test("a saved design task has every text field the Mac app's History needs, so it opens there", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0xab]))).body;
  replyWith(EXPLAIN, "Idea: like a post office.");
  await saveTask({ id: live.id });
  const { body } = await getJSON(`/api/saved/${live.id}`);
  const required = macSavedTaskStringFields();
  assert.ok(required.length >= 10, `read only ${required.length} fields from SavedTasks.swift`);
  assert.deepEqual(required.filter((key) => typeof body[key] !== "string"), []);
});

test("a saved design task shows the whole design in the Mac app's text", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0xac]), { addNext: "1. Cache" })).body;
  replyWith(EXPLAIN, "Idea: like a post office.");
  await saveTask({ id: live.id });
  const { body } = await getJSON(`/api/saved/${live.id}`);
  assert.equal(body.solution, "I see\nClient → App → DB\n\nAdd next\n1. Cache");
});

test("saving a design answer not explained yet explains it with the design explain prompt", async () => {
  const live = (await checkDesignOf(Buffer.from([0xff, 0xd8, 0xad]))).body;
  replyWith(EXPLAIN, "Idea: like a post office.");
  const { explained } = await saveTask({ id: live.id });
  const explainRequest = fakeRequests.filter((request) => !request.text?.format?.name).at(-1);
  assert.deepEqual([explained.explained, explainRequest.input[0].content], [true, design.explainSystemPrompt]);
});

test("a saved coding task says it is a coding task", async () => {
  const live = await analyzeOneScreen(Buffer.from([0xff, 0xd8, 0xae]));
  await saveTask({ id: live.id });
  assert.equal((await getJSON(`/api/saved/${live.id}`)).body.kind, "coding");
});

// --- Brute force ---

const BRUTE_FORCE_ANSWER = {
  summary: "Check every pair.",
  codeSnippet: "for a in nums:\n    for b in nums: pass",
  timeComplexity: "O(n^2)",
  spaceComplexity: "O(1)",
  whySlow: "It compares the same numbers again and again.",
};

/** A live coding answer with code, as Brute force needs. */
async function analyzeCodingTask(fields = {}) {
  replyWith(ANALYZE, analysisJSON({ question: "Two sum", codeSnippet: "return seen", ...fields }));
  return (await analyze()).body;
}

test("brute force answers with the brute-force version and the id of the answer it is for", async () => {
  const live = await analyzeCodingTask();
  replyWith(BRUTE_FORCE, JSON.stringify(BRUTE_FORCE_ANSWER));
  const { status, body } = await bruteForce({ id: live.id });
  assert.deepEqual([status, body], [200, { id: live.id, bruteForce: BRUTE_FORCE_ANSWER }]);
});

test("brute force sends its own prompts with the current task and code", async () => {
  await analyzeCodingTask();
  replyWith(BRUTE_FORCE, JSON.stringify(BRUTE_FORCE_ANSWER));
  await bruteForce();
  const request = fakeRequests.at(-1);
  const prompt = userText(request);
  assert.deepEqual(
    [
      request.input[0].content,
      prompt.startsWith(contract.bruteForceInstructions.join("\n")),
      prompt.includes("Current question: Two sum"),
      prompt.includes("Current codeSnippet: return seen"),
    ],
    [contract.bruteForceSystemPrompt, true, true, true],
  );
});

test("brute force leaves the live answer exactly as it was", async () => {
  const live = await analyzeCodingTask();
  replyWith(BRUTE_FORCE, JSON.stringify(BRUTE_FORCE_ANSWER));
  await bruteForce({ id: live.id });
  assert.deepEqual(await latest(), live);
});

test("brute force finishing after a newer capture does not touch the newer answer", async () => {
  const old = await analyzeCodingTask();
  replyWith(BRUTE_FORCE, JSON.stringify(BRUTE_FORCE_ANSWER), { delayMs: 300 });
  const pending = bruteForce({ id: old.id });
  const newer = await analyzeCodingTask({ question: "Newer" });
  const { body } = await pending;
  assert.deepEqual([body.id, await latest()], [old.id, newer]);
});

test("brute force for a replaced answer is refused before calling the model", async () => {
  await analyzeCodingTask();
  const requestsBefore = fakeRequests.length;
  const { status } = await bruteForce({ id: "an-older-answer" });
  assert.deepEqual([status, fakeRequests.length], [409, requestsBefore]);
});

test("brute force for an answer without code is refused before calling the model", async () => {
  await analyzeCodingTask({ codeSnippet: "", detectedContentType: "multiple_choice" });
  const requestsBefore = fakeRequests.length;
  const { status, body } = await bruteForce();
  assert.deepEqual([status, /has no code/.test(body.error), fakeRequests.length], [400, true, requestsBefore]);
});

test("brute force for a design answer is refused before calling the model", async () => {
  await checkDesignOf(Buffer.from([0xff, 0xd8, 0xb1]));
  const requestsBefore = fakeRequests.length;
  const { status, body } = await bruteForce();
  assert.deepEqual([status, /has no code/.test(body.error), fakeRequests.length], [400, true, requestsBefore]);
});

test("a brute-force reply that is not JSON answers 502", async () => {
  await analyzeCodingTask();
  replyWith(BRUTE_FORCE, '{"summary":"cut of');
  const { status, body } = await bruteForce();
  assert.deepEqual([status, /unreadable/.test(body.error)], [502, true]);
});

test("an OpenAI error during brute force is reported as JSON", async () => {
  await analyzeCodingTask();
  replyWith(BRUTE_FORCE, "Your API key has expired.", { status: 401 });
  const { status, body } = await bruteForce();
  assert.deepEqual([status, body.error, /expired/.test(body.details)], [500, "Failed to write the brute-force version.", true]);
});
