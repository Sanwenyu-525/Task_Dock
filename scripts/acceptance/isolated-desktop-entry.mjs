// Run the complete native scenario (driver, app and helpers) on the same private desktop.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
  const launcher = fileURLToPath(new URL("./isolated_desktop.py", import.meta.url));
  const inside = Boolean(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP);
  const args = inside ? ["--check"] : ["--", process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  const child = spawnSync("python", [launcher, ...args], { stdio: "inherit", windowsHide: true });
  if (child.error) throw child.error;
  if (!inside || child.status !== 0) process.exit(child.status ?? 2);
}
