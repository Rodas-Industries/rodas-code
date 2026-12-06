import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
export async function readClipboard({ platform = process.platform, env = process.env, run = execute } = {}) {
  const commands = platform === "win32"
    ? [["powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::Write((Get-Clipboard -Raw))"]]]
    : platform === "darwin" ? [["pbpaste", []]]
    : [...(env.WAYLAND_DISPLAY ? [["wl-paste", ["--no-newline"]]] : []), ["xclip", ["-selection", "clipboard", "-o"]], ["xsel", ["--clipboard", "--output"]]];
  for (const [command, args] of commands) {
    try {
      const { stdout } = await run(command, args, { encoding: "utf8", windowsHide: true, timeout: 8000, maxBuffer: 1_000_000 });
      if (typeof stdout !== "string" || stdout.length > 100000) throw new Error("Clipboard text is too large.");
      return stdout;
    } catch {}
  }
  throw new Error("Clipboard unavailable. Use your terminal paste shortcut, such as Ctrl+Shift+V or right-click paste.");
}
