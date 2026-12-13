import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { planDevCargoRun, runDevCargo } from "./dev-cargo-run.mjs";

test("split Dev passes Cargo options and leaves application arguments untouched", () => {
  const options = ["--no-default-features", "--features=foo", "--profile", "dev",
    "--target", "x86_64-pc-windows-msvc", "--target-dir", "D:\\path with spaces", "--color", "always"];
  const appArgs = ["", "--profile", '带"引号', "--", "tail"];
  assert.deepEqual(planDevCargoRun(["run", ...options, "--", ...appArgs]), {
    buildArgs: ["build", ...options, "--bin", "task-dock", "--message-format=json-render-diagnostics"],
    appArgs,
  });
  assert.deepEqual(planDevCargoRun(["run", "--bin=task-dock"]).buildArgs,
    ["build", "--bin=task-dock", "--message-format=json-render-diagnostics"]);
});

test("split Dev refuses incompatible Cargo semantics rather than launching the wrong executable", () => {
  for (const args of [["build"], ["run", "--example", "hello"], ["run", "--bin", "sidecar"],
    ["run", "--bin=task-dock", "--bin=task-dock"], ["run", "--target", "--quiet"],
    ["run", "--message-format=json"], ["run", "--manifest-path", "./other.toml"]]) {
    assert.throws(() => planDevCargoRun(args));
  }
});

function fixture({ status = 0, source = [], runtimeStatus = 17, signal = null } = {}) {
  const calls = [];
  const diagnostics = [];
  const launch = (command, args, options) => {
    calls.push({ command, args, options });
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    if (calls.length === 1) {
      setImmediate(() => {
        for (const row of source) proc.stdout.write(JSON.stringify(row) + "\n");
        proc.stdout.end();
        proc.emit("close", status, signal);
      });
    } else {
      setImmediate(() => proc.emit("close", runtimeStatus, null));
    }
    return proc;
  };
  const cwd = path.dirname(process.execPath);
  const artifact = { reason: "compiler-artifact", target: { name: "task-dock", kind: ["bin"] },
    manifest_path: path.join(cwd, "Cargo.toml"), executable: process.execPath, fresh: true };
  return { calls, diagnostics, artifact, opts: { cwd, launch, writeError: x => diagnostics.push(x) } };
}

const windows = { skip: process.platform !== "win32" };
test("only the current package's successful Cargo artifact starts the Dev runtime", windows, async () => {
  const source = [];
  const f = fixture({ source });
  source.push({ ...f.artifact, target: { name: "sidecar", kind: ["bin"] } }, {
    ...f.artifact, manifest_path: path.join(f.opts.cwd, "another", "Cargo.toml"),
  }, {
    reason: "compiler-message", message: { rendered: "diagnostic\n" },
  }, f.artifact);
  assert.equal(await runDevCargo(["run", "--color", "always", "--", "a b", ""], f.opts), 17);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].command, "powershell.exe");
  assert.equal(f.calls[0].args.includes("--dev-runtime"), false);
  assert.match(Buffer.from(f.calls[0].args.at(-1).slice(1), "base64").toString(), /^build --color always/);
  assert.equal(f.calls[1].args.includes("--dev-runtime"), true);
  assert.equal(f.calls[1].args.at(-2), process.execPath);
  assert.equal(Buffer.from(f.calls[1].args.at(-1).slice(1), "base64").toString(), '"a b" ""');
  assert.equal(f.calls[1].options.cwd, f.opts.cwd);
  assert.deepEqual(f.diagnostics, ["diagnostic\n"]);
});

test("failed, cancelled or ambiguous Cargo output never starts the application", windows, async () => {
  for (const [status, signal, expected] of [[101, null, 101], [null, "SIGTERM", 130]]) {
    const source = [];
    const failed = fixture({ status, signal, source });
    source.push(failed.artifact);
    assert.equal(await runDevCargo(["run"], failed.opts), expected);
    assert.equal(failed.calls.length, 1);
  }

  for (const ambiguous of [false, true]) {
    const source = [];
    const f = fixture({ source });
    if (ambiguous) source.push(f.artifact, { ...f.artifact, executable: path.join(f.opts.cwd, "another.exe") });
    await assert.rejects(runDevCargo(["run"], f.opts), /exactly one/);
    assert.equal(f.calls.length, 1);
  }
});
