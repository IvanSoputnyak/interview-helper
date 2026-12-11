// Socket.io viewers and shared-screen frames, exercised over the raw Engine.IO v4 polling transport
// (see helpers/socket-polling.js), so no socket.io-client dependency is needed.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.OPENAI_API_KEY = "";

const { startListening, httpServer } = require("../server");
const { lanAddresses } = require("../lib/local-network");
const { SOCKET_CONNECT, binaryAttachment, createPollingClient, eventNames } = require("./helpers/socket-polling");

const MAX_FRAME_BYTES = 3 * 1024 * 1024;
/** This machine's Wi-Fi/Ethernet address: connecting through it looks like another device on the network. */
const [LAN_ADDRESS] = lanAddresses();
const NEEDS_LAN = { skip: !LAN_ADDRESS && "no Wi-Fi/Ethernet address on this machine" };
/** Client on this Mac (loopback). */
let client;
/** Client arriving over the network, like a phone. */
let phoneClient;
let baseUrl;
let phoneUrl;

/** Compares by size first: a deepEqual failure on a multi-MB buffer spends minutes rendering the diff. */
function assertSameFrame(received, expected) {
  assert.equal(received.length, expected.length);
  assert.ok(received.equals(expected));
}

test.before(async () => {
  const { port } = await startListening(0, "0.0.0.0");
  baseUrl = `http://127.0.0.1:${port}`;
  phoneUrl = `http://${LAN_ADDRESS}:${port}`;
  client = createPollingClient(baseUrl);
  phoneClient = LAN_ADDRESS && createPollingClient(phoneUrl);
});

test.after(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
});

test("a socket needs no token to connect", async () => {
  const { packets } = await client.connect();
  assert.ok(packets.some((packet) => packet.startsWith(SOCKET_CONNECT)));
});

// Runs before any frame is shared, so the viewer is told nothing is being shared.
test("a new socket immediately receives the latest analysis, the saved-screen count and screen:stop", async () => {
  const { packets } = await client.connect();
  assert.deepEqual(eventNames(packets), ["analysis:update", "captures:update", "screen:stop"]);
});

/** POSTs one frame the way the Mac app's "Share to phone" does. */
function postFrame(bytes, { url = baseUrl, type = "image/jpeg" } = {}) {
  return fetch(`${url}/api/frame`, { method: "POST", headers: { "content-type": type }, body: bytes });
}

test("a phone on the network receives the shared frame", NEEDS_LAN, async () => {
  const frame = Buffer.from([0xff, 0xd8, 11]);
  await postFrame(frame);

  const { packets } = await phoneClient.connect();

  assertSameFrame(binaryAttachment(packets), frame);
});

test("a frame a phone sends over its connection is ignored", NEEDS_LAN, async () => {
  const frame = Buffer.from([0xff, 0xd8, 12]);
  await postFrame(frame);
  const phone = await phoneClient.connect();

  await phoneClient.emitBinary(phone.sid, "screen:frame", Buffer.from([0xff, 0xd8, 13]));

  assertSameFrame(binaryAttachment((await client.connect()).packets), frame);
});

test("screen:stop from a phone does not stop sharing", NEEDS_LAN, async () => {
  const frame = Buffer.from([0xff, 0xd8, 14]);
  await postFrame(frame);
  const phone = await phoneClient.connect();

  await phoneClient.emit(phone.sid, "screen:stop");

  assertSameFrame(binaryAttachment((await client.connect()).packets), frame);
});

test("a viewer that reconnects is resent the analysis, the saved-screen count and latest frame", async () => {
  await postFrame(Buffer.from([0xff, 0xd8, 3]));

  const { packets } = await client.connect();

  assert.deepEqual(eventNames(packets), ["analysis:update", "captures:update", "screen:frame"]);
});

test("a viewer disconnecting does not clear the shared frame", async () => {
  const frame = Buffer.from([0xff, 0xd8, 10]);
  await postFrame(frame);
  const viewer = await client.connect();

  await client.close(viewer.sid);

  assertSameFrame(binaryAttachment((await client.connect()).packets), frame);
});

test("a frame from the Mac app reaches an already connected viewer", async () => {
  const viewer = await client.connectViewer();
  const frame = Buffer.from([0xff, 0xd8, 20]);

  await postFrame(frame);

  assertSameFrame(binaryAttachment(await client.poll(viewer.sid)), frame);
});

test("a viewer still receiving a frame gets only the newest one once it confirms, skipping the ones between", async () => {
  const viewer = await client.connectViewer();
  await postFrame(Buffer.from([0xff, 0xd8, 30]));
  const firstFramePackets = await client.poll(viewer.sid);
  await postFrame(Buffer.from([0xff, 0xd8, 31]));
  const newest = Buffer.from([0xff, 0xd8, 32]);
  await postFrame(newest);

  await client.confirmFrames(viewer.sid, firstFramePackets);

  assertSameFrame(binaryAttachment(await client.poll(viewer.sid)), newest);
});

test("a frame held back for a slow viewer is dropped when sharing stops", async () => {
  const viewer = await client.connectViewer();
  await postFrame(Buffer.from([0xff, 0xd8, 33]));
  const firstFramePackets = await client.poll(viewer.sid);
  await postFrame(Buffer.from([0xff, 0xd8, 34]));
  await fetch(`${baseUrl}/api/frame/stop`, { method: "POST" });
  await client.poll(viewer.sid);

  await client.confirmFrames(viewer.sid, firstFramePackets);
  const nextShare = Buffer.from([0xff, 0xd8, 35]);
  await postFrame(nextShare);

  assertSameFrame(binaryAttachment(await client.poll(viewer.sid)), nextShare);
});

test("a viewer that connects after the Mac app sent a frame receives it at once", async () => {
  const frame = Buffer.from([0xff, 0xd8, 21]);
  await postFrame(frame);

  assertSameFrame(binaryAttachment((await client.connect()).packets), frame);
});

test("the Mac app's frame is accepted with 204", async () => {
  assert.equal((await postFrame(Buffer.from([0xff, 0xd8, 22]))).status, 204);
});

test("an empty frame from the Mac app is rejected and the last frame is kept", async () => {
  const frame = Buffer.from([0xff, 0xd8, 23]);
  await postFrame(frame);

  const response = await postFrame(new Uint8Array(0));

  assert.equal(response.status, 400);
  assertSameFrame(binaryAttachment((await client.connect()).packets), frame);
});

test("a frame that is not a JPEG is rejected", async () => {
  assert.equal((await postFrame(Buffer.from([137, 80, 78, 71]), { type: "image/png" })).status, 400);
});

test("an oversized frame from the Mac app is rejected with JSON 413", async () => {
  const response = await postFrame(Buffer.alloc(MAX_FRAME_BYTES + 1));
  assert.deepEqual([response.status, /exceeds/.test((await response.json()).error)], [413, true]);
});

test("stop from the Mac app clears the picture on connected viewers", async () => {
  await postFrame(Buffer.from([0xff, 0xd8, 24]));
  const viewer = await client.connect();

  await fetch(`${baseUrl}/api/frame/stop`, { method: "POST" });

  assert.deepEqual(eventNames(await client.poll(viewer.sid)), ["screen:stop"]);
});

test("a viewer that connects after the Mac app stopped receives no frame", async () => {
  await postFrame(Buffer.from([0xff, 0xd8, 25]));
  await fetch(`${baseUrl}/api/frame/stop`, { method: "POST" });

  assert.equal(binaryAttachment((await client.connect()).packets), null);
});

test("another device cannot send frames", NEEDS_LAN, async () => {
  assert.equal((await postFrame(Buffer.from([0xff, 0xd8, 28]), { url: phoneUrl })).status, 403);
});

test("another device cannot stop sharing", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/frame/stop`, { method: "POST" })).status, 403);
});

test("a phone on the network can save the shared screen for a long question", NEEDS_LAN, async () => {
  await postFrame(Buffer.from([0xff, 0xd8, 40]));
  assert.equal((await fetch(`${phoneUrl}/api/capture`, { method: "POST" })).status, 200);
});

// This file runs the server without an API key.
test("analyzing saved screens without an API key answers 400 that says the key is missing", async () => {
  await postFrame(Buffer.from([0xff, 0xd8, 41]));
  await fetch(`${baseUrl}/api/capture`, { method: "POST" });
  const response = await fetch(`${baseUrl}/api/analyze-captures`, { method: "POST" });
  assert.deepEqual([response.status, (await response.json()).error], [400, "OPENAI_API_KEY is missing."]);
});

test("a phone on the network can discard the saved screens", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/captures/discard`, { method: "POST" })).status, 200);
});

// Saving is for every phone; browsing and deleting saved tasks is for this Mac only.
const SAVED_TASK_ID = "0b6f9a52-3c1e-4d2b-9f4a-1e2d3c4b5a69";

test("a phone on the network can reach Save (400 here only because nothing was analyzed)", NEEDS_LAN, async () => {
  const response = await fetch(`${phoneUrl}/api/saved`, { method: "POST" });
  assert.equal(response.status, 400);
});

test("another device cannot list saved tasks", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/saved`)).status, 403);
});

test("another device cannot open a saved task", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/saved/${SAVED_TASK_ID}`)).status, 403);
});

test("another device cannot see a saved screen", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/saved/${SAVED_TASK_ID}/screens/1`)).status, 403);
});

test("another device cannot delete a saved task", NEEDS_LAN, async () => {
  assert.equal((await fetch(`${phoneUrl}/api/saved/${SAVED_TASK_ID}`, { method: "DELETE" })).status, 403);
});
