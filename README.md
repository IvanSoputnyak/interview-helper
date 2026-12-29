# Interview Helper (Native macOS)

Menu bar app: capture a coding question, analyze it with OpenAI, view results on this Mac. With the Node backend running (`make start`), the app needs no key of its own (the server uses the key in `.env`) and turns a phone or tablet into a **portable screen**: watch the Mac's screen live and have the AI solve and explain it from another room (see [Portable screen: how to use it](#portable-screen-how-to-use-it)).

## Features

- Native macOS tray app (Swift/AppKit), no Electron. Requires macOS 14+ (ScreenCaptureKit).
- Global hotkey: `Option + Shift + S` (captures the display under the cursor, leaving out Interview Helper's own windows; downscaled to 2048px). If another app already owns the shortcut, the menu item says "hotkey unavailable" and still works.
- **AI uses the default key in `.env` through the local server** (`make start`, nothing to type); a capture made on the Mac also shows on the phone. To use a different key on the Mac, check **Use my own OpenAI key** in Settings: the app then calls OpenAI directly with it (the phone keeps the default key, and Mac captures stop showing on the phone). Unchecking deletes no key.
- **Design check on the phone** (system design): its own button and prompt. It reads the whiteboard you are drawing on (draw.io, Excalidraw, Miro…), your notes and the task, and says what it sees, a verdict, the next things to draw (at most 3), problems, and which interview steps are still missing. Tap it again as you draw and it says what changed.
- **Long questions on the phone**: **Capture** saves the screen, you scroll and capture again (up to 6 screens), then **Analyze N screens** sends them all as one question.
- **Share to phone**: in the IH menu; while on, the app sends the screen under the mouse to the server whenever it changes (checked about 7 times a second; a still screen is re-sent every 2 s), and the IH icon turns solid to show it is live (solid with **!**: something is wrong; the menu's **Phone** line says what). Turning it off or quitting clears the picture on the phone.
- Your own API key (optional) stored in Keychain; minimal Q&A history on disk (question, answer code, id, timestamp), viewable via menu **Show history** or the **History** button.
- **Saved tasks**: tap **Save** under an answer on the phone to keep it, with the screenshot(s) the AI saw and its plain-words explanation, to go through later. If you didn't tap Explain first, the server writes the explanation just after saving. They show at the top of the Mac app's **History** (menu **Show history** or the **History** button): click one to see the screenshots, task, code, approach, time/memory and explanation; **Copy as text** puts the task, answer, code and explanation on the clipboard as plain text, ready to paste into any chat; **Delete this saved task** removes it. Kept on this Mac in `data/saved/` until you delete them, one folder per task named by when it was saved and what it is about (for example `2026-12-11_1440_implement-the-datacenter-registry_d5068574`; tasks saved by older versions keep their id-named folders). The server must be running (`make start`) to show them.
- **Auto-reconnect**: network drops and OpenAI 408/429/5xx are retried up to 3× (1s/2s/4s backoff); timeouts (client or 504) are retried only once, since a slow reasoning answer already waited the full 180s; when offline, waits up to 30s for the network first. Progress shows in the menu status and on the Improve / Explain buttons. Bad keys, other 4xx, and `insufficient_quota` fail immediately.
- **Results window**: **Explain simply** adds a beginner walkthrough under the solution (idea with an everyday comparison, a small example in short steps, the answer, one thing to watch out for; cached per answer, toggle Hide/Show); **Hide solution** collapses the answer to just the question (stays hidden for new captures until shown again); **Improve** reviews and fixes the solution.
- **Settings**: OpenAI API key (optional, see above); **Model** picked from a list (`gpt-6-luna` fastest and default, `gpt-6.1-terra` balanced, `gpt-6.2-sol` most careful); **Reasoning effort** Low (default, fastest) / Medium / High. Model and effort apply to analyze, improve and explain, on the Mac and on the phone (the server saves the choice in `data/settings.json`, so restarts keep it); **History size** (Q&A rows kept and shown in History, 1–500, default 25; blank or invalid means 25; lowering it hides older rows at once and removes them from disk on the next capture).
- **Analysis prompt**: built-in default; optional custom prompt via menu. Code is written in the language shown on screen, or in Python when no language is shown (this rule is in the system prompt, so it also applies with a custom prompt).
- **Prompts + output schema live in one file**, [`shared/analysis-contract.json`](shared/analysis-contract.json), shared by the app and the Node server (the phone's Design check has its own prompts and fields in its `systemDesign` part, used only by the server for now). After editing it run `make contract` (regenerates `AnalysisContract.generated.swift`); `make test` fails while the Swift copy is stale.

### Optional backend: portable screen (not required for the Mac app)

- Node server + phone/tablet viewer on the same Wi‑Fi (`make start`, then open `h.local` on the phone). Share the Mac's screen with **Share to phone** in the IH menu, watch it live on the phone, and tap **Capture & analyze**; **Improve** and **Explain** work there too. The native Mac app works without it. Step-by-step: [Portable screen: how to use it](#portable-screen-how-to-use-it).

## Quick start (Makefile)

From the repo root:

```bash
make mac-app-debug   # recommended: builds the real .app bundle (Screen Recording identity) and opens it
# With make start running no key is needed; otherwise Settings → paste an OpenAI API key. ⌥⇧S to capture
```

Or run from source: `make mac-native` (Swift only, no Node).

Optional backend + viewer:

```bash
make env && make install
# Edit .env: OPENAI_API_KEY
make start
```

### Desktop icon

`make desktop-icon` puts **Start Interview Helper** on the Desktop. Double-click it to start the server (skipped if it is already running; output goes to `data/server.log`) and open the app; if something is missing it says what in an alert. The first time, macOS asks whether **Start Interview Helper** may access files in your Desktop folder (where this repo lives): choose **Allow**. The server keeps running in the background after you quit the app; restarting the Mac stops it. Run `make desktop-icon` again if you move the repo folder.

Other useful targets: `make all` (env + install + Swift build), `make test`, `make start`, `make dev`, `make clean`.  
Run `make` or `make help` for the full list.

## Setup (manual)

1. `npm install` (or `make install`)
2. `cp .env.example .env` (or `make env`)
3. Set `OPENAI_API_KEY`.
4. Run the backend: `npm start` or `make start` (the native app is independent; see Quick start).

### “I don’t see the app”

Interview Helper is a **menu bar app** (like Wi‑Fi or Spotlight): it does **not** show in the Dock. Look at the **top-right of the screen** for **“IH”** next to the clock and click it for the menu. The first time you run it, an informational dialog explains this. When run directly from Terminal (e.g. `make mac-native`), a line is also printed to stderr.

## Portable screen: how to use it

See the Mac's screen live on a phone or tablet anywhere on the same Wi‑Fi, and have the AI read and explain it with one tap.

```
Mac (IH → Share to phone) ──on every change──▶ server on the Mac ──▶ phone/tablet viewer
                                              │
                         tap "Capture & analyze" → latest frame → OpenAI → answer on the phone
```

### One-time setup (on the Mac)

1. Install Node.js (version 20 or newer, from nodejs.org), then from the repo folder run:
   ```bash
   make env && make install
   ```
2. Open `.env` in a text editor and set `OPENAI_API_KEY=sk-…` (your OpenAI key).

### Each time you use it

1. **Start the server** on the Mac (or double-click the [desktop icon](#desktop-icon), which also opens the app):
   ```bash
   make start
   ```
   It prints the phone address:
   ```
   Phone:  h.local   (if that does not open: http://192.168.0.185)
   Mac:    IH menu (top right) → Share to phone
   ```
   The first time, macOS may ask whether `node` may accept incoming connections: choose **Allow**, or the phone can't connect.
2. **Share the Mac's screen**: open the Interview Helper app (`make mac-app-debug` the first time; it lives in the menu bar as **IH**), click **IH → Share to phone**. The IH icon turns solid. It shares the screen your mouse is on; click it again to stop.
3. **Open the viewer on the phone/tablet**: in Safari or Chrome, type `h.local`. It is the same address every time, with nothing to copy. If the browser searches for it instead, type `h.local/`.
   - Tip: on iPhone/iPad tap **Share → Add to Home Screen** so it opens like an app next time.

### On the phone/tablet

- **Live screen**: the page opens on the Mac's screen, updated within about a quarter of a second of a change. The line under it says `Live · <time>` with the time of the last frame; if that time stops changing, the share has paused (see troubleshooting). Pinch to zoom in on small text.
- **Capture & analyze**: sends the newest frame to the AI, which works out what the screen asks for and does that: solve a coding challenge, review code, fix a bug or error message, explain or refactor code, write tests or a query, or answer a design or multiple-choice question. The answer appears below while the AI is still writing it: first a short summary (the answer or verdict), then the code (numbered and colored like in an editor; swipe sideways on long lines); time/memory (when speed matters) follow once it is done, all in plain words. The approach is folded away and named for the task, for example **Steps** for a challenge or **Issues** for a code review; tap it to open it. For a step-by-step walkthrough, tap **Explain**.
- **Capture** (for a question longer than one screen): saves the screen you see now without analyzing it. Scroll the question on the Mac, tap **Capture** again, and repeat until you have all of it (up to 6 screens). **Analyze N screens** then sends them all to the AI, in order, as one question; it is OK if they overlap. Tapping **Capture** before the screen changed saves nothing and says to scroll first. Every phone sees the same saved screens. **Discard** throws them away to start over; after a successful analysis they are emptied by themselves (if it fails they are kept, so just tap again). **Capture & analyze** still analyzes only the current screen and leaves saved screens alone.
- **Design check** (for a system design interview): sends the current screen to the AI with a separate system design prompt. It reads your whiteboard (draw.io, Excalidraw, Miro or any other: boxes, arrows and their labels, in any layout, neat or hand-drawn), a design written only as text (bullet points, "A -> B", steps), your notes and the task, and answers in this order:
  - **I see**: the boxes and arrows it read, one path per line (Client → Load balancer → App → DB), any box not connected to anything, and your main notes. Check this first: if it misread an arrow or a label, zoom in on the board and tap again.
  - **Verdict**: one line on the design so far.
  - **Add next**: at most 3 short actions to draw or write next, most important first (for example "Add Cache between App and DB").
  - **Issues**: problems in the design, drawn or written, such as a single point of failure or a box not connected to anything.
  - **Still to do**: ✓ or ✗ for each interview step (requirements, numbers, API, data model, main flow, deep dives).
  - **Full design** and **Likely follow-ups** (folded; tap to open): the finished design, and questions an interviewer may ask, with short answers.

  With an empty board it gives a starting design. **Tap Design check again as you draw**: while a design answer is shown, it is sent along with the new screen, so the answer starts with what changed (for example "Cache added.") and does not repeat advice you already followed. After a coding answer or **Clear** it starts fresh. For a board bigger than one screen, use **Capture** on each part, then **Design check N screens**. Under a design answer, **Improve** becomes **Stress test** (what breaks with 10× traffic, a failed box, lost or old data, and the fixes), and **Explain** follows one request through the boxes. **Save** keeps it like any answer; the Mac app's History shows the design sections as text (and **Copy as text** includes them).
- **Explain**: a short beginner walkthrough of the current answer in a box like the code block: **Idea**, **Example**, numbered steps, **Answer** and **Watch out**. It appears under **Explained simply**.
- **Brute force** (only for answers with code): shows the simplest "try everything" version of the solution in its own block under the answer: the idea in one sentence, the code (same language and names), time/memory, and why it is slow. The main answer stays as it is, so you can start with brute force and then move on to the better solution. If there is no separate brute-force version, it says why. It is not kept by **Save**, and only the phone has this button.
- **Improve**: asks the AI to re-check the answer for bugs, missed edge cases and speed, and replaces it with the improved version.
- **Save**: keeps this answer on the Mac, with the screenshot(s) it was made from and its explanation, to go through later in the Mac app's **History**. Saving is instant. If you didn't tap **Explain** first, it says **Saved. Adding the explanation…** and then **Saved with the explanation.** once the AI has written it (one more AI request). If that fails, the task stays saved without an explanation and it says why. Tapping **Save** again after **Explain** or **Improve** updates the same saved task (it says **Saved copy updated.**); an explanation written before **Improve** is not kept with the improved code, so the improved code gets its own. While an answer is still being written it says to wait.
- **Clear**: removes the current answer from every phone, leaving just the live screen and **Capture & analyze**.

Several phones or tablets can watch at once; a new answer shows on all of them.

### If the connection drops

You don't need to reload anything; both pages recover on their own.

- **Wi‑Fi drops or the server restarts**: the phone shows **Connection lost · reconnecting…** in red and keeps trying every few seconds; on the Mac the IH icon shows **!** and the menu's **Phone** line says it can't reach the server. Both recover on their own once the server is back: the phone gets the latest answer and screen again, and the Mac keeps sharing (no need to turn Share to phone on again).
- **Phone was locked or you switched apps**: when you come back after 5 seconds or more, the viewer reconnects at once, so the picture is current within a second or two.
- **Frozen picture**: if no new frame arrives for 5 seconds, the line under the screen says **No new frame for …s** and why (reconnecting, or a problem on the Mac), so a frozen picture is never mistaken for live.
- **A button fails mid-request** (Capture & analyze, Capture, Analyze N screens, Improve, Explain, Brute force): it's retried automatically up to 3 times (after 1, 2 and 4 seconds) and shows **Reconnecting (1/3)…**. If the phone is offline, it first shows **Waiting for connection…** and waits up to 30 seconds for the connection to return, then continues. Problems that retrying can't fix (such as a missing API key) are shown at once.
- **OpenAI is busy or rate-limited**: the server retries OpenAI twice by itself before reporting an error.
- **Not recovered automatically**: if you turn Share to phone off (or quit the app), turn it on again from the IH menu.

**To stop**: click **IH → Share to phone** to turn sharing off, then press `Ctrl+C` in the Terminal running the server.

### Privacy

- The live picture only travels over your Wi‑Fi, from the Mac to the server (also on the Mac) to your phone.
- Only the frames you analyze go to OpenAI: the current one for **Capture & analyze** or **Design check**, or the screens you saved with **Capture**. Tapping **Design check** while a design answer is shown also sends that answer's text, so the AI can say what changed.
- Tasks you **Save** stay on this Mac in `data/saved/` (answer, explanation and screenshots) until you delete them in the Mac app's History. Saving an answer that has no explanation yet sends that answer's text (not the screenshots) to OpenAI once more to explain it. Any phone on the Wi‑Fi can save, but only this Mac can list, open or delete saved tasks.
- When you turn **Share to phone** off or quit the app, the server forgets the last frame and the phone clears the picture, so an old screen is never shown or analyzed later. Screens saved with **Capture** are kept (in memory only) until you analyze or discard them, or the server stops.
- There is no password: anyone on the same Wi‑Fi who opens `h.local` can watch the shared screen and tap the buttons (which spends your OpenAI credit). Use it on your home Wi‑Fi, not on café or office networks.
- Only the Mac running the server can share a screen or replace it; phones can only watch and ask.

### Troubleshooting

| Problem | Fix |
|---|---|
| Phone says the page can't be opened | Phone and Mac must be on the same Wi‑Fi (not guest Wi‑Fi). Check the server is still running. In **System Settings → Network → Firewall**, allow `node`. If `h.local` doesn't work (some Android phones), use the IP address `make start` prints next to it, for example `http://192.168.0.185`. |
| "Waiting for a shared screen…" on the phone | On the Mac, click **IH → Share to phone** (open the app with `make mac-app-debug` if IH isn't in the menu bar). |
| IH icon shows **!** | Open the IH menu: the **Phone** line says what's wrong (server not running: run `make start`; capture failed: allow Interview Helper in **System Settings → Privacy & Security → Screen Recording**). It keeps retrying by itself. |
| "Failed to start server" with `EADDRINUSE` | Something else already uses port 80 (or the server is already running in another Terminal). Stop it, or set `PORT=3000` in `.env`; the phone address then becomes `h.local:3000`. |
| "No new frame for …s (check the IH menu on the Mac)" | The app stopped sending: the IH icon shows **!** and the menu's **Phone** line says why (usually Screen Recording permission). |
| "Sharing stopped on the Mac" | Share to phone was turned off or the app quit. Turn it on again from the IH menu. |
| "No new frame for …s (reconnecting)" or "Connection lost" that never clears | The server isn't running or the Wi‑Fi is down. Check the Terminal running `make start` and the phone's Wi‑Fi; the page reconnects by itself once it can. |
| Design check's **I see** has a box or arrow wrong | The AI sees the screen shrunk to at most 2048px, so small draw.io labels and thin arrowheads can be misread. Zoom in on the board (or capture it in parts with **Capture**), then tap **Design check** again. |
| "Up to 6 screens. Analyze or discard them first." | Tap **Analyze 6 screens** (or **Discard**), then capture the rest of the question. |
| "No shared screen yet" when tapping Capture & analyze or Capture | Turn on **IH → Share to phone** first. (Right after a server restart the phone retries this for a few seconds while the Mac reconnects.) |
| History says "The server isn't running, so saved tasks can't be shown" | Start the server (`make start` or the desktop icon), then click **History** again. Nothing is lost: saved tasks stay in `data/saved/`. |
| "OPENAI_API_KEY is missing." | Add the key to `.env` and restart the server (`Ctrl+C`, then `make start`). |
| Text in the analysis looks wrong | The AI sees the screen shrunk to at most 2048px on its longest side. Make the text bigger on the Mac (zoom in), then capture again. |

## Environment variables

- `PORT` - server port (`80` default, so the phone opens plain `h.local`)
- `OPENAI_API_KEY` - OpenAI API key

## Commands

| Make | npm |
|------|-----|
| `make all` | (no single npm equivalent; runs env, install, swift-build) |
| `make mac-native` | `npm run mac:native` |
| `make start` | `npm start` |
| `make dev` | `npm run dev` |
| `make test` | `npm test` (Node API + Swift unit tests, all against a fake OpenAI server: the tests never see the key in `.env`, and any request to the real OpenAI API is refused, so running them costs nothing; Swift tests build in `~/Library/Caches/InterviewHelper/swift-test`, because iCloud-synced Desktop/Documents folders tag build output and codesign then rejects the test bundle — override with `SWIFT_TEST_BUILD`) |
