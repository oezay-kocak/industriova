// Run against an extracted Windows build: node scripts/test-starter-dialog.mjs <app-directory> [screenshot.png]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [, , appDirectory, screenshot] = process.argv;
assert(appDirectory, "Provide the directory containing Industriova Next.exe");
const sandbox = await mkdtemp(join(tmpdir(), "industriova-layout-"));
const reservation = createServer().listen(0, "127.0.0.1");
await once(reservation, "listening");
const { port } = reservation.address();
await new Promise((done) => reservation.close(done));
const app = spawn(join(resolve(appDirectory), "Industriova Next.exe"), [], {
  cwd: resolve(appDirectory),
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    INDUSTRIOVA_NEXT_HIDDEN_TEST: "1",
    INDUSTRIOVA_NEXT_SAVE_PATH: join(sandbox, "company.sqlite"),
    WEBVIEW2_USER_DATA_FOLDER: join(sandbox, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port
  }
});
const exit = once(app, "exit");
let socket;

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await predicate();
    if (result) return result;
    await delay(150);
  }
  throw new Error("The test did not reach the expected application state");
}

try {
  const url = await waitFor(async () => {
    assert.equal(app.exitCode, null, "Desktop application exited before WebView2 was ready");
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
        signal: AbortSignal.timeout(400)
      });
      const targets = await response.json();
      return targets.find((item) => item.type === "page" && /^https?:\/\/tauri\.localhost(?:\/|$)/.test(item.url))
        ?.webSocketDebuggerUrl;
    } catch {
      return undefined;
    }
  });
  socket = new WebSocket(url);
  await once(socket, "open", { signal: AbortSignal.timeout(5000) });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  });
  function command(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolveCommand, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error("CDP timed out: " + method));
      }, 7000);
      pending.set(id, (response) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (response.error) reject(new Error(JSON.stringify(response.error)));
        else resolveCommand(response.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  await waitFor(() => evaluate('!!document.querySelector("dialog[open] .building-choices")'));
  await evaluate('document.fonts.ready.then(() => true)');
  const widths = [1400, 1024, 840, 620, 480, 360, 320];
  for (const width of widths) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const layout = await evaluate('(' + function () {
      const dialog = document.querySelector("dialog[open]");
      const room = dialog.getBoundingClientRect();
      const labels = [...dialog.querySelectorAll(".building-option .btn")].map((button) => {
        const box = button.getBoundingClientRect();
        const tile = button.closest(".building-option").getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button);
        const lines = [...range.getClientRects()];
        const inside = lines.length > 0 && lines.every((line) =>
          line.left >= box.left - 1 && line.right <= box.right + 1 &&
          line.top >= box.top - 1 && line.bottom <= box.bottom + 1);
        return {
          name: button.textContent.trim(), inside,
          wholeWords: [...button.firstChild.textContent.matchAll(/\S+/g)].every(({0: word, index}) => {
            range.setStart(button.firstChild, index);
            range.setEnd(button.firstChild, index + word.length);
            return range.getClientRects().length === 1;
          }),
          withinTile: box.left >= tile.left - 1 && box.right <= tile.right + 1,
          withinDialog: box.left >= room.left - 1 && box.right <= room.right + 1
        };
      });
      return { width: innerWidth, labels, horizontalOverflow: dialog.scrollWidth > dialog.clientWidth + 1 };
    }.toString() + ')()');
    assert.equal(layout.width, width);
    assert.deepEqual(layout.labels.map((label) => label.name), [
      "Mining Complex", "Drilling Field", "Agricultural Estate"
    ]);
    for (const label of layout.labels) {
      assert(label.inside && label.wholeWords && label.withinTile && label.withinDialog, width + " px: " + JSON.stringify(label));
    }
    assert(!layout.horizontalOverflow, width + " px: the dialog scrolls horizontally");
    console.log(width + " px: all three labels fit");
  }
  await command("Emulation.setDeviceMetricsOverride", {
    width: screenshot ? 1400 : 840, height: screenshot ? 900 : 640, deviceScaleFactor: 1, mobile: false
  });
  await evaluate('document.querySelector(".building-option .btn").click()');
  await waitFor(() => evaluate('document.querySelector(".building-option .btn")?.getAttribute("aria-pressed") === "true"'));
  if (screenshot) {
    await delay(500);
    const capture = await command("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(resolve(screenshot), Buffer.from(capture.data, "base64"), { flag: "wx" });
  }
  await evaluate('document.querySelector(".industrial-actions .btn.yellow").click()');
  await waitFor(() => evaluate('window.__TAURI_INTERNALS__.invoke("game_snapshot").then(s => s.state.starter_claimed)'));
  console.log("The starter dialog accepted the selected site through the application.");
} finally {
  socket?.close();
  if (app.exitCode === null) app.kill();
  await exit;
}
