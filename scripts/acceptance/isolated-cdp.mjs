import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

export function connectIsolatedCDP(endpoint, options) {
  if (process.platform === "win32") {
    const launcher = fileURLToPath(new URL("./isolated_desktop.py", import.meta.url));
    const url = new URL(endpoint);
    if (url.hostname !== "127.0.0.1") throw new Error("验收只连接本轮的回环端口");
    execFileSync("python", [launcher, "--check-port", url.port], { windowsHide: true, stdio: "inherit" });
  }
  return chromium.connectOverCDP(endpoint, options);
}
