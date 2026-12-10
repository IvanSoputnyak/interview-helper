// Runs scripts/launch-interview-helper.sh and the desktop icon made by scripts/build-desktop-launcher.sh in a
// throwaway copy of the repo. node and open are stand-ins on PATH, so tests never start the real server, announce
// h.local or open an app. The applet's own AppleScript (the alert) runs only when Finder opens the icon.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFile, execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..");
const COPIED_FILES = [
  "scripts/launch-interview-helper.sh",
  "scripts/build-desktop-launcher.sh",
  "scripts/build-mac-icon.sh",
  "scripts/signing-identity.sh",
  "macos-native/Resources/AppIcon-1024.png",
];
const MAC_APP = "dist/InterviewHelperMac.app";
const LAUNCHER_APP = "Start Interview Helper.app";
const LAUNCHER_ID = "com.interviewhelper.launcher";
/** What the applet runs (see LAUNCHER_WRAPPER in build-desktop-launcher.sh). */
const LAUNCHER_WRAPPER = "Contents/Resources/start.sh";
/** Spaces, a quote and a non-ASCII letter: the path must survive shell quoting in both scripts. */
const AWKWARD_DIR_NAME = "IH repo ü 'q'";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const FAKE_SERVER_MODES = { healthy: "healthy", exitsAtOnce: "exits-at-once", neverAnswers: "never-answers" };

const startedServerPids = [];
const tempDirs = [];

test.after(() => {
  for (const pid of startedServerPids) {
    try {
      process.kill(pid);
    } catch {
      // Already gone.
    }
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(name) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ih-launcher-")), name);
  fs.mkdirSync(dir);
  tempDirs.push(path.dirname(dir));
  return dir;
}

/** A free localhost port (taken and released again). */
async function freePort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A health endpoint like server.js's, standing in for a server that is already running. */
async function runningServer(port) {
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ ok: true })));
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}

/** Copy of the repo parts the scripts use; `without` leaves some out to simulate a missing build or install. */
function makeRepo({ envFile, without = [] }) {
  const root = makeTempDir(AWKWARD_DIR_NAME);
  for (const file of COPIED_FILES) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), path.join(root, file));
  }
  for (const dir of [MAC_APP, "node_modules"].filter((dir) => !without.includes(dir))) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(root, ".env"), envFile);
  return root;
}

/** Stand-ins for node and open that record how they were called into `calls/`. */
function makeFakeBin({ withNode = true } = {}) {
  const bin = makeTempDir("bin");
  const calls = path.join(bin, "calls");
  fs.mkdirSync(calls);
  const fakes = {
    open: `printf '%s\\n' "$@" >> '${calls}/open'`,
  };
  if (withNode) {
    fakes.node = [
      `printf '%s|%s\\n' "$PWD" "$*" >> '${calls}/node'`,
      `echo $$ >> '${calls}/node.pid'`,
      'case "$FAKE_SERVER_MODE" in',
      `  ${FAKE_SERVER_MODES.healthy}) exec '${process.execPath}' -e "require('http').createServer((q, r) => r.end(JSON.stringify({ ok: true }))).listen(process.env.FAKE_PORT, '127.0.0.1')" ;;`,
      `  ${FAKE_SERVER_MODES.exitsAtOnce}) echo "Error: listen EADDRINUSE" >&2; exit 1 ;;`,
      `  ${FAKE_SERVER_MODES.neverAnswers}) exec sleep 30 ;;`,
      "esac",
    ].join("\n");
  }
  for (const [name, body] of Object.entries(fakes)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  }
  return { bin, calls };
}

function recordedCalls(calls, name) {
  const file = path.join(calls, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function rememberStartedServers(calls) {
  startedServerPids.push(...recordedCalls(calls, "node.pid").map(Number));
}

/** Runs a script (async, so this process can still answer as a running server); resolves with exit code and output. */
function run(command, args, { bin, port, mode = FAKE_SERVER_MODES.healthy, extraEnv = {} }) {
  const env = {
    PATH: `${bin}:${SYSTEM_PATH}`,
    HOME: os.homedir(),
    // Ad hoc, so tests never use (or ask the keychain for) the developer certificate.
    CODESIGN_IDENTITY: "-",
    FAKE_PORT: String(port),
    FAKE_SERVER_MODE: mode,
    ...extraEnv,
  };
  return new Promise((resolve) => {
    execFile(command, args, { env, timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

/** A repo copy, fake tools and a free port, ready to run the launch script. */
async function launchSetup({ without, withNode, envFile } = {}) {
  const port = await freePort();
  const root = makeRepo({ envFile: envFile ?? `PORT=${port}\n`, without });
  const fakes = makeFakeBin({ withNode });
  return { root, port, ...fakes };
}

async function launch(setup, options = {}) {
  const result = await run("/bin/bash", [path.join(setup.root, "scripts/launch-interview-helper.sh")], { ...setup, ...options });
  rememberStartedServers(setup.calls);
  return result;
}

// --- launch-interview-helper.sh ---

test("launcher starts server.js in the repo folder when no server is running", async () => {
  const setup = await launchSetup();
  await launch(setup);
  assert.deepEqual(recordedCalls(setup.calls, "node"), [`${setup.root}|server.js`]);
});

test("launcher opens the Mac app once the server answers", async () => {
  const setup = await launchSetup();
  await launch(setup);
  assert.deepEqual(recordedCalls(setup.calls, "open"), [path.join(setup.root, MAC_APP)]);
});

test("launcher exits successfully after starting the server", async () => {
  const setup = await launchSetup();
  const { code } = await launch(setup);
  assert.equal(code, 0);
});

test("launcher does not start a second server when one is already running", async (t) => {
  const setup = await launchSetup();
  const server = await runningServer(setup.port);
  t.after(() => server.close());
  await launch(setup);
  assert.deepEqual(recordedCalls(setup.calls, "node"), []);
});

test("launcher still opens the Mac app when the server is already running", async (t) => {
  const setup = await launchSetup();
  const server = await runningServer(setup.port);
  t.after(() => server.close());
  await launch(setup);
  assert.deepEqual(recordedCalls(setup.calls, "open"), [path.join(setup.root, MAC_APP)]);
});

test("launcher reads a quoted PORT from .env", async () => {
  const port = await freePort();
  const setup = await launchSetup({ envFile: `OPENAI_API_KEY=x\nPORT="${port}"\n` });
  const { code } = await launch({ ...setup, port });
  assert.equal(code, 0);
});

test("launcher ignores a comment after PORT in .env, as dotenv does", async () => {
  const port = await freePort();
  const setup = await launchSetup({ envFile: `PORT=${port} # phone address\n` });
  const { code } = await launch({ ...setup, port });
  assert.equal(code, 0);
});

test("launcher fails with the server log when the server exits at once", async () => {
  const setup = await launchSetup();
  const { code, stderr } = await launch(setup, { mode: FAKE_SERVER_MODES.exitsAtOnce });
  assert.deepEqual([code, /The server did not start[\s\S]*EADDRINUSE/.test(stderr)], [1, true]);
});

test("launcher reports a crashed server at once instead of waiting the full start time", async () => {
  const setup = await launchSetup();
  const startedAt = Date.now();
  await launch(setup, { mode: FAKE_SERVER_MODES.exitsAtOnce, extraEnv: { IH_START_WAIT_SECONDS: "10" } });
  assert.ok(Date.now() - startedAt < 5000, "took the full wait, so a crash was not noticed");
});

test("launcher does not open the Mac app when the server fails", async () => {
  const setup = await launchSetup();
  await launch(setup, { mode: FAKE_SERVER_MODES.exitsAtOnce });
  assert.deepEqual(recordedCalls(setup.calls, "open"), []);
});

test("launcher gives up when the server never answers", async () => {
  const setup = await launchSetup();
  const { code, stderr } = await launch(setup, {
    mode: FAKE_SERVER_MODES.neverAnswers,
    extraEnv: { IH_START_WAIT_SECONDS: "1" },
  });
  assert.deepEqual([code, stderr.includes("The server did not start")], [1, true]);
});

test("launcher stops a server that never answered, so it does not block the next try", async () => {
  const setup = await launchSetup();
  await launch(setup, { mode: FAKE_SERVER_MODES.neverAnswers, extraEnv: { IH_START_WAIT_SECONDS: "1" } });
  const [serverPid] = recordedCalls(setup.calls, "node.pid").map(Number);
  assert.equal(isRunning(serverPid), false);
});

test("launcher fails when the Mac app is not built", async () => {
  const setup = await launchSetup({ without: [MAC_APP] });
  const { code, stderr } = await launch(setup);
  assert.deepEqual([code, stderr.includes("make mac-app-debug")], [1, true]);
});

test("launcher fails when Node.js is not on PATH", async () => {
  const setup = await launchSetup({ withNode: false });
  const { code, stderr } = await launch(setup);
  assert.deepEqual([code, stderr.includes("Node.js is not installed")], [1, true]);
});

test("launcher fails when the server's packages are not installed", async () => {
  const setup = await launchSetup({ without: ["node_modules"] });
  const { code, stderr } = await launch(setup);
  assert.deepEqual([code, stderr.includes("make install")], [1, true]);
});

test("launcher fails when PORT in .env is not a number", async () => {
  const setup = await launchSetup({ envFile: "PORT=eighty\n" });
  const { code, stderr } = await launch(setup);
  assert.deepEqual([code, stderr.includes('PORT in .env must be a number (it is "eighty")')], [1, true]);
});

test("launcher fails when the start wait is not a whole number of seconds", async () => {
  const setup = await launchSetup();
  const { code, stderr } = await launch(setup, { extraEnv: { IH_START_WAIT_SECONDS: "0" } });
  assert.deepEqual([code, stderr.includes("IH_START_WAIT_SECONDS")], [1, true]);
});

// --- build-desktop-launcher.sh and the icon it makes ---

async function buildLauncher(setup, destination) {
  return run("/bin/bash", [path.join(setup.root, "scripts/build-desktop-launcher.sh"), destination], setup);
}

/** Double-clicking the icon makes the applet run its wrapper; this runs the wrapper the same way, minus Finder. */
async function clickLauncher(setup, destination, options = {}) {
  const result = await run(path.join(destination, LAUNCHER_APP, LAUNCHER_WRAPPER), [], { ...setup, ...options });
  rememberStartedServers(setup.calls);
  return result;
}

function plistValue(appPath, key) {
  return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(appPath, "Contents/Info.plist")], {
    encoding: "utf8",
  }).trim();
}

function bundleId(appPath) {
  return plistValue(appPath, "CFBundleIdentifier");
}

test("builder makes the launcher app with its own bundle id", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desk top ü");
  await buildLauncher(setup, destination);
  assert.equal(bundleId(path.join(destination, LAUNCHER_APP)), LAUNCHER_ID);
});

test("builder gives the launcher the Interview Helper icon", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  const appIcon = path.join(makeTempDir("icon"), "AppIcon.icns");
  execFileSync("/bin/bash", [path.join(setup.root, "scripts/build-mac-icon.sh"), appIcon]);
  const iconName = plistValue(path.join(destination, LAUNCHER_APP), "CFBundleIconFile");
  const launcherIcon = path.join(destination, LAUNCHER_APP, "Contents/Resources", `${iconName}.icns`);
  assert.ok(fs.readFileSync(launcherIcon).equals(fs.readFileSync(appIcon)));
});

test("builder leaves the launcher with a valid code signature", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  assert.doesNotThrow(() => execFileSync("codesign", ["--verify", "--strict", path.join(destination, LAUNCHER_APP)], { stdio: "pipe" }));
});

test("clicking the launcher opens the Mac app from a folder with spaces, quotes and non-ASCII letters", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desk top ü");
  await buildLauncher(setup, destination);
  await clickLauncher(setup, destination);
  assert.deepEqual(recordedCalls(setup.calls, "open"), [path.join(setup.root, MAC_APP)]);
});

test("clicking the launcher succeeds when everything starts, so the applet shows no alert", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  const { code } = await clickLauncher(setup, destination);
  assert.equal(code, 0);
});

test("clicking the launcher passes the launch failure on for the applet's alert", async () => {
  const setup = await launchSetup({ without: [MAC_APP] });
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  const { code, stderr } = await clickLauncher(setup, destination);
  assert.deepEqual([code, stderr.includes("The Mac app is not built yet")], [1, true]);
});

test("clicking the launcher after the repo folder moved says so", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  fs.rmSync(path.join(setup.root, "scripts/launch-interview-helper.sh"));
  const { code, stderr } = await clickLauncher(setup, destination);
  assert.deepEqual([code, stderr.includes("folder was moved or deleted")], [1, true]);
});

test("builder replaces its own earlier launcher", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  const { code } = await buildLauncher(setup, destination);
  assert.equal(code, 0);
});

test("builder keeps the earlier launcher when a rebuild fails", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  await buildLauncher(setup, destination);
  fs.rmSync(path.join(setup.root, "macos-native/Resources/AppIcon-1024.png"));
  const { code } = await buildLauncher(setup, destination);
  assert.deepEqual([code, bundleId(path.join(destination, LAUNCHER_APP))], [1, LAUNCHER_ID]);
});

test("builder refuses to replace a different app with the same name", async () => {
  const setup = await launchSetup();
  const destination = makeTempDir("Desktop");
  const otherApp = path.join(destination, LAUNCHER_APP);
  fs.mkdirSync(path.join(otherApp, "Contents"), { recursive: true });
  execFileSync("/usr/libexec/PlistBuddy", ["-c", "Add :CFBundleIdentifier string com.example.other", path.join(otherApp, "Contents/Info.plist")]);
  const { code } = await buildLauncher(setup, destination);
  assert.deepEqual([code, bundleId(otherApp)], [1, "com.example.other"]);
});

test("builder fails when the destination folder does not exist", async () => {
  const setup = await launchSetup();
  const { code, stderr } = await buildLauncher(setup, path.join(makeTempDir("Desktop"), "missing"));
  assert.deepEqual([code, stderr.includes("Destination folder does not exist")], [1, true]);
});
