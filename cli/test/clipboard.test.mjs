import { test } from "node:test";
import assert from "node:assert/strict";
import { readClipboard } from "../src/clipboard.mjs";

for (const platform of ["win32", "darwin", "linux"]) test(platform + ": clipboard reads preserve Unicode, tabs, and trailing newlines without a shell", async () => {
  const content = "first\r\n\tsecond 👩‍💻\n", calls = [];
  const value = await readClipboard({ platform, env: { WAYLAND_DISPLAY: "fixture" }, run: async (command, args, options) => { calls.push({ command, args, options }); return { stdout: content }; } });
  assert.equal(value, content); assert.equal(calls.length, 1);
  assert.equal(calls[0].options.windowsHide, true); assert.equal(calls[0].options.shell, undefined);
  assert.equal(calls[0].options.timeout, 8000);
  assert.equal(calls[0].command, platform === "win32" ? "powershell.exe" : platform === "darwin" ? "pbpaste" : "wl-paste");
});

test("clipboard fallback reports a bounded error without exposing subprocess output", async () => {
  const calls = [];
  assert.equal(await readClipboard({ platform: "linux", env: {}, run: async command => { calls.push(command); if (command === "xclip") throw new Error("missing"); return { stdout: "fixture" }; } }), "fixture");
  assert.deepEqual(calls, ["xclip", "xsel"]);
  await assert.rejects(readClipboard({ platform: "win32", run: async () => { throw new Error("private clipboard data"); } }), error => /Clipboard unavailable/.test(error.message) && !error.message.includes("private"));
  await assert.rejects(readClipboard({ platform: "win32", run: async () => ({ stdout: "x".repeat(100001) }) }), /Clipboard unavailable/);
});
