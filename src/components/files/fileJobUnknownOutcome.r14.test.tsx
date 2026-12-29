// @vitest-environment jsdom
//! Real transfer orchestration / pane delete and trash drag hooks; mock only IPC, terminal replies and refresh/store sinks.
//! No disk, OS, native actions, database, real selection or diagnostics write.
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileJobSnapshot, FsOpReport } from "../../lib/bridge";
import type { PanelDragExportDeps } from "./panel/panelTransferTypes";

type Call = { command: string; args: Record<string, unknown> };
const m = vi.hoisted(() => ({
  calls: [] as Call[],
  blocked: [] as string[],
  failure: undefined as unknown,
  job: null as FileJobSnapshot | null,
  finish: vi.fn(), register: vi.fn(), queue: vi.fn(), invalidate: vi.fn(),
  notifyDirs: vi.fn(), remove: vi.fn(), toast: vi.fn(),
  t: (key: string, vars?: Record<string, string | number | undefined>) =>
    vars ? key + ":" + JSON.stringify(vars) : key,
  stateKey: "fixture-one",
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "diagnostics_record" || command === "diagnostics_status") return undefined;
    m.calls.push({ command, args });
    if (["fs_copy_job_start", "fs_move_job_start", "fs_delete_job_start"].includes(command)) {
      if (m.failure !== undefined) throw m.failure;
      return m.job;
    }
    m.blocked.push(command);
    throw new Error("Unexpected native command " + command);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../lib/filesWorkspace/fileJobs", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/filesWorkspace/fileJobs")>(),
  registerFileJob: (job: FileJobSnapshot) => m.register(job),
  finishFileJob: (id: string) => m.finish(id),
  refreshFileJobs: () => m.queue(),
}));
vi.mock("../../lib/filesWorkspace/dirCache", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/filesWorkspace/dirCache")>(),
  invalidateDirs: (paths: string[]) => m.invalidate(paths),
}));
vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: m.t, locale: "zh-CN" }) }));
vi.mock("../../store/useUiStore", () => {
  const state = { showToast: m.toast };
  return { useUiStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
    getState: () => state,
  }) };
});
vi.mock("../../store/useFilesWorkspaceStore", () => ({
  useFilesWorkspaceStore: {
    getState: () => ({ stateKey: m.stateKey, activePaneId: "fixture-pane",
      notifyDirsChanged: m.notifyDirs, removePathsFromSelections: m.remove }),
  },
}));
import { runTransferJob } from "../../lib/filesWorkspace/transferFlow";
import { usePaneFileDelete } from "./pane/usePaneFileDelete";
import { usePanelDragExport } from "./panel/usePanelDragExport";
import { cancelFwDrag, startFwDrag, updateFwHover, TRASH_DROP_PANE_ID } from "../../lib/filesWorkspace/interactions";

const SRC = "C:\\Fixture\\source";
const DST = "D:\\Fixture\\target";
const OTHER = "E:\\Fixture\\unrelated";
const A = SRC + "\\a.txt";
const B = SRC + "\\b.txt";
const paths = [A, B];
const complete = (patch: Partial<FileJobSnapshot> = {}): FileJobSnapshot => ({
  id: "fixture-accepted", kind: "copy", status: "completed", phase: "done",
  total: 2, done: 2, ok: 2, failed: 0, partial: 0, skipped: 0,
  startedMs: 1, finishedMs: 2, cancelable: false, cancelRequested: false,
  failures: [], message: null, ...patch,
});
const okReport = (deleteOp = false): FsOpReport => ({
  operationId: "fixture-op", attempted: 2, ok: 2, failed: 0, partial: 0, skipped: 0,
  entries: paths.map((source, i) => ({ source, target: deleteOp ? null : DST + "\\" + (i ? "b.txt" : "a.txt"),
    status: "ok", reason: null })),
});
const rejected = (code: string, message: string, category: string) => ({ code, message, category, severity: "error", retryable: false });
const timeout = new Error("transport timeout");
const unknownReason = (reason: string) => m.t("fw.queue.outcomeUnconfirmedReason", { reason });
const unknownNotice = "fw.queue.outcomeUnconfirmed";
const writes = (command: string) => m.calls.filter(c => c.command === command);
function assertNoGuesses() {
  expect(m.calls.every(c => ["fs_copy_job_start", "fs_move_job_start", "fs_delete_job_start"].includes(c.command))).toBe(true);
  expect(m.remove).not.toHaveBeenCalled();
}
function expectUnknown(message: string, refresh: ReturnType<typeof vi.fn>, affected: string[]) {
  expect(m.toast).toHaveBeenCalledExactlyOnceWith(message, { kind: "warning" });
  expect(m.queue).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(affected);
  assertNoGuesses();
}
function pane() {
  const setDialog = vi.fn();
  const hook = renderHook(({ dirPath, projectIdentity }: { dirPath: string; projectIdentity: string }) =>
    usePaneFileDelete({ paneId: "fixture-pane", dirPath, tabId: "fixture-tab", projectIdentity,
      pageActive: true, layoutEditMode: false, t: m.t, showToast: m.toast, setDialog }),
    { initialProps: { dirPath: SRC, projectIdentity: "fixture-one" } });
  return hook;
}
function drag() {
  const deps: PanelDragExportDeps = {
    pageActive: true, hydrated: true, paneTargets: [],
    setDropHint: vi.fn(), hoverZoneRef: { current: null }, nativeDragOut: { current: false },
    setTransferPicker: vi.fn(), setConflictPending: vi.fn(), setPreviewPending: vi.fn(), previewPending: null,
    lastTransferTargetRef: { current: null }, previewSelectionRef: { current: null },
    unboundTransferStarts: { current: 0 }, refreshTransferNotices: vi.fn(),
    activeTransferNotices: { current: new Set<string>() }, recentTransferNotices: { current: new Set<string>() },
    requestTransfer: vi.fn(async () => null), fileActionContextEpoch: { current: 0 },
    dropScopeEpoch: { current: 0 }, dropPaneEpochs: { current: new Map<string, number>() },
    nextDropPaneEpoch: { current: 0 },
  };
  return renderHook(() => usePanelDragExport(deps));
}
function dropTrash() {
  startFwDrag({ kind: "files", paths, fromPaneId: "fixture-pane" }, 40, 40);
  updateFwHover({ type: "trash", paneId: TRASH_DROP_PANE_ID });
  fireEvent.pointerUp(window);
}
beforeEach(() => {
  m.calls.length = 0; m.blocked.length = 0; m.failure = undefined;
  m.stateKey = "fixture-one"; m.job = complete({ status: "running", done: 0, ok: 0, finishedMs: 0 });
  m.finish.mockReset(); m.finish.mockResolvedValue({ job: complete(), report: okReport() });
  m.queue.mockReset(); m.queue.mockResolvedValue([]);
  m.register.mockClear(); m.invalidate.mockClear(); m.notifyDirs.mockClear(); m.remove.mockClear(); m.toast.mockClear();
});
afterEach(() => {
  cleanup(); cancelFwDrag(); expect(m.blocked).toEqual([]);
});

describe("file workspace initial job receipt reconciliation", () => {
  it("copy submit transport failure is explicitly unknown, single dispatch, exact source and target refresh", async () => {
    const before = vi.fn(), after = vi.fn(), started = vi.fn(), settled = vi.fn(), transferred = vi.fn();
    m.failure = timeout;
    const result = await runTransferJob({ effect: "copy", paths, targetDir: DST, t: m.t, showToast: m.toast,
      beforeJobStart: before, afterJobStartSettled: after, afterJobStarted: started, afterJobSettled: settled, onTransferred: transferred });
    expect(result).toEqual({ job: null, report: null });
    expect(writes("fs_copy_job_start")).toHaveLength(1);
    expect(writes("fs_copy_job_start")[0].args).toMatchObject({ paths, targetDir: DST });
    expect(before).toHaveBeenCalledTimes(1); expect(after).toHaveBeenCalledTimes(1);
    expect(started).not.toHaveBeenCalled(); expect(settled).not.toHaveBeenCalled();
    expect(transferred).not.toHaveBeenCalled(); expect(m.finish).not.toHaveBeenCalled();
    expectUnknown(unknownReason("transport timeout"), m.invalidate, [DST, SRC]);
  });
  it("accepted move with a rejected finish (NOT_FOUND) is not a known failed write or replay", async () => {
    m.finish.mockRejectedValue(rejected("NOT_FOUND", "receipt gone", "not_found"));
    const settled = vi.fn(), transferred = vi.fn();
    const result = await runTransferJob({ effect: "move", paths, targetDir: DST, t: m.t, showToast: m.toast,
      afterJobSettled: settled, onTransferred: transferred });
    expect(result).toEqual({ job: null, report: null });
    expect(writes("fs_move_job_start")).toHaveLength(1);
    expect(m.register).toHaveBeenCalledExactlyOnceWith(m.job);
    expect(m.finish).toHaveBeenCalledExactlyOnceWith("fixture-accepted");
    expect(settled).not.toHaveBeenCalled(); expect(transferred).not.toHaveBeenCalled();
    expectUnknown(unknownReason("receipt gone"), m.invalidate, [DST, SRC]);
  });
  it("lost terminal result refreshes even if caller handles normal success refresh; no report leaks to selection cleanup", async () => {
    m.finish.mockResolvedValue({ job: null, report: okReport() });
    const settled = vi.fn(), transferred = vi.fn();
    const result = await runTransferJob({ effect: "move", paths, targetDir: DST, t: m.t, showToast: m.toast,
      invalidate: false, afterJobSettled: settled, onTransferred: transferred });
    expect(result).toEqual({ job: null, report: null });
    expect(settled).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(transferred).not.toHaveBeenCalled();
    expect(writes("fs_move_job_start")).toHaveLength(1);
    expectUnknown(unknownNotice, m.invalidate, [DST, SRC]);
  });
  it("explicit structured preflight validation preserves known failure and does not reconcile or retry", async () => {
    m.failure = rejected("VALIDATION_ERROR", "bad request", "validation");
    const result = await runTransferJob({ effect: "copy", paths, targetDir: DST, t: m.t, showToast: m.toast });
    expect(result).toEqual({ job: null, report: null });
    expect(writes("fs_copy_job_start")).toHaveLength(1);
    expect(m.toast).toHaveBeenCalledExactlyOnceWith("bad request", { kind: "error" });
    expect(m.queue).not.toHaveBeenCalled(); expect(m.invalidate).not.toHaveBeenCalled();
    expect(m.finish).not.toHaveBeenCalled(); assertNoGuesses();
  });
  it("a genuinely complete copy still succeeds; a second explicit copy uses a new operation id", async () => {
    const transferred = vi.fn();
    const request = { effect: "copy" as const, paths, targetDir: DST, t: m.t, showToast: m.toast, onTransferred: transferred };
    const first = await runTransferJob(request);
    const second = await runTransferJob(request);
    expect(first.job?.status).toBe("completed"); expect(second.report?.ok).toBe(2);
    expect(writes("fs_copy_job_start")).toHaveLength(2);
    expect(writes("fs_copy_job_start")[0].args.operationId).not.toBe(writes("fs_copy_job_start")[1].args.operationId);
    expect(transferred).toHaveBeenCalledTimes(2);
    expect(m.toast.mock.calls.every(c => c[1].kind === "success")).toBe(true);
    expect(m.queue).not.toHaveBeenCalled(); expect(m.invalidate).toHaveBeenCalledTimes(2);
  });
  it("pane permanent delete unknown start leaves all selection intact and no undo receipt", async () => {
    m.failure = timeout;
    const f = pane();
    let result: string[] = [];
    await act(async () => { result = await f.result.current.doDelete(paths, true); });
    expect(result).toEqual([]); expect(f.result.current.canUndoDelete).toBe(false);
    expect(writes("fs_delete_job_start")).toHaveLength(1);
    expect(writes("fs_delete_job_start")[0].args).toMatchObject({ paths, permanent: true });
    expect(m.finish).not.toHaveBeenCalled();
    expectUnknown(unknownReason("transport timeout"), m.notifyDirs, [SRC]);
  });
  it("pane accepted delete completion rejected after scope switch only invalidates captured original directories", async () => {
    let rejectFinish!: (reason: unknown) => void;
    const held = new Promise<never>((_, reject) => { rejectFinish = reject; });
    m.finish.mockReturnValue(held);
    const f = pane();
    let pending!: Promise<string[]>;
    await act(async () => { pending = f.result.current.doDelete(paths, false); });
    expect(m.finish).toHaveBeenCalledTimes(1);
    m.stateKey = "fixture-two";
    f.rerender({ dirPath: OTHER, projectIdentity: "fixture-two" });
    await act(async () => {
      rejectFinish(rejected("NOT_FOUND", "receipt gone", "not_found"));
      expect(await pending).toEqual([]);
    });
    expect(f.result.current.canUndoDelete).toBe(false);
    expect(writes("fs_delete_job_start")).toHaveLength(1);
    expectUnknown(unknownReason("receipt gone"), m.notifyDirs, [SRC]);
    expect(m.notifyDirs.mock.calls.flat(2)).not.toContain(OTHER);
  });
  it("pane accepted then missing terminal does not clear paths or enable undo", async () => {
    m.finish.mockResolvedValue({ job: null, report: okReport(true) });
    const f = pane();
    await act(async () => { expect(await f.result.current.doDelete(paths, false)).toEqual([]); });
    expect(f.result.current.canUndoDelete).toBe(false);
    expect(writes("fs_delete_job_start")).toHaveLength(1);
    expectUnknown(unknownNotice, m.notifyDirs, [SRC]);
  });
  it("pane explicit permission refusal remains known error; cancellation keeps existing real outcome", async () => {
    const f = pane();
    m.failure = rejected("PERMISSION_DENIED", "denied", "permission");
    await act(async () => { expect(await f.result.current.doDelete(paths, true)).toEqual([]); });
    expect(m.toast).toHaveBeenCalledExactlyOnceWith("denied", { kind: "error" });
    expect(m.queue).not.toHaveBeenCalled(); expect(m.notifyDirs).not.toHaveBeenCalled();
    m.failure = undefined; m.toast.mockClear();
    m.finish.mockResolvedValue({ job: complete({ kind: "delete", status: "cancelled", done: 0, ok: 0,
      cancelRequested: true }), report: { ...okReport(true), attempted: 0, ok: 0, entries: [] } });
    await act(async () => { expect(await f.result.current.doDelete(paths, false)).toEqual([]); });
    expect(m.toast).toHaveBeenCalledExactlyOnceWith(m.t("fw.queue.cancelledResult", { ok: 0, remaining: 2 }), { kind: "warning" });
    expect(m.queue).not.toHaveBeenCalled(); expect(m.notifyDirs).toHaveBeenCalledTimes(1);
    expect(writes("fs_delete_job_start")).toHaveLength(2);
  });
  it("actual trash pointer-up unknown submission refreshes its original parent, no retry or selection clearing", async () => {
    m.failure = timeout;
    drag(); dropTrash();
    await waitFor(() => expect(m.toast).toHaveBeenCalled());
    expect(writes("fs_delete_job_start")).toHaveLength(1);
    expect(writes("fs_delete_job_start")[0].args).toMatchObject({ paths, permanent: false });
    expect(m.finish).not.toHaveBeenCalled();
    expectUnknown(unknownReason("transport timeout"), m.invalidate, [SRC]);
  });
  it("trash accepted lost terminal plus failed read-only queue reconciliation is still unknown, never resubmitted", async () => {
    m.queue.mockRejectedValue(new Error("queue not reachable"));
    m.finish.mockResolvedValue({ job: null, report: okReport(true) });
    drag(); dropTrash();
    await waitFor(() => expect(m.toast).toHaveBeenCalled());
    expect(writes("fs_delete_job_start")).toHaveLength(1);
    expect(m.finish).toHaveBeenCalledExactlyOnceWith("fixture-accepted");
    expectUnknown(unknownNotice, m.invalidate, [SRC]);
  });
});
