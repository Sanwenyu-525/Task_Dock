/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameBuild, GameTestRecord } from "./types";
import type { GameTestFact } from "./testFactApi";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
const api = vi.hoisted(() => ({
  gameBuildList: vi.fn(), gameBuildSave: vi.fn(), gameBuildDelete: vi.fn(),
  gameTestSave: vi.fn(), gameTestDelete: vi.fn(), workspaceItemList: vi.fn(), fsOpen: vi.fn(),
}));
const factsApi = vi.hoisted(() => ({ gameTestFactList: vi.fn() }));
const checksApi = vi.hoisted(() => ({ recheckGameArtifact: vi.fn() }));
const objectDialog = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => api);
vi.mock("./testFactApi", () => ({ ...factsApi, gameTestTrustLabel: { manual: "人工登记", imported: "外部导入", controlled: "受控执行", legacy_unverified: "历史来源未核实" } }));
vi.mock("./artifactCheck", async (load) => ({ ...(await load<typeof import("./artifactCheck")>()), recheckGameArtifact: checksApi.recheckGameArtifact }));
vi.mock("./GameContentDialog", () => ({ default: (props: unknown) => { objectDialog(props); return <div role="dialog" aria-label="对象测试与验收" />; } }));
import GameBuildsPanel from "./GameBuildsPanel";
const baseProps = {
  projectId: "p1", projectName: "测试游戏", kind: "game" as const, archived: false,
  rootPath: "D:\\proj", rootExists: true, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(),
};
const build: GameBuild = {
  id: "b1", projectId: "p1", target: "Windows", engine: "Godot", config: "Release", status: "success",
  builtAt: "2026-11-16T09:00:00+08:00", logPath: "", logSummary: "编译通过", artifactPath: "", source: "manual", itemId: null,
  note: "", createdAt: "2026-11-16T09:00:00+08:00", updatedAt: "2026-11-16T09:00:00+08:00", logExists: false, artifactExists: false, itemExists: true,
};
const testRecord: GameTestRecord = {
  id: "t1", projectId: "p1", buildId: "b1", title: "主流程回归", scope: "关卡进入", result: "passed",
  testedAt: "2026-11-16T09:10:00+08:00", summary: "3 项通过", defectCount: 0, itemId: null, note: "原始备注",
  createdAt: "2026-11-16T09:10:00+08:00", updatedAt: "2026-11-16T09:10:00+08:00", buildExists: true, itemExists: true,
};
const fact: GameTestFact = {
  factId: "project_test:t1", recordKind: "project_test", recordId: "t1", projectId: "p1", title: testRecord.title,
  scope: testRecord.scope, result: testRecord.result, source: "manual", trust: "manual", environment: "",
  evidenceStatus: "reported", executedAt: testRecord.testedAt, buildId: "b1", projectTest: testRecord,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetAllMocks();
  api.gameBuildList.mockResolvedValue({ builds: [build] });
  factsApi.gameTestFactList.mockResolvedValue({ facts: [fact], total: 1 });
  api.workspaceItemList.mockResolvedValue({ items: [] });
  api.gameBuildSave.mockResolvedValue({ build });
  api.gameTestSave.mockResolvedValue({ test: testRecord });
  api.gameBuildDelete.mockResolvedValue({ ok: true });
  api.gameTestDelete.mockResolvedValue({ ok: true });
  api.fsOpen.mockResolvedValue(undefined);
});
afterEach(cleanup);
async function ready() { await screen.findByText("主流程回归"); await screen.findByText("Windows"); }

describe("GameBuildsPanel", () => {
  it("统一事实消费复核DTO，保留原结果，复核后刷新当前事实页", async () => {
    const artifactCheck = { id: "check", status: "stale" as const, reason: "构建产物摘要已改变", checkedAt: "2026-12-08T08:00:00Z",
      source: "content_sha256", originalSha256: "a".repeat(64), currentSha256: "b".repeat(64), artifactPath: "D:\\project\\build.zip", executorId: "taskdock.artifact_sha256.v1" };
    factsApi.gameTestFactList.mockResolvedValue({ facts: [{ ...fact, recordKind: "object_run", recordId: "run", objectId: "o1", source: "automated", trust: "controlled", projectTest: null, artifactCheck }], total: 1 });
    checksApi.recheckGameArtifact.mockResolvedValue({ ...artifactCheck, id: "check-restored", status: "available", currentSha256: artifactCheck.originalSha256 });
    render(<GameBuildsPanel {...baseProps} />);
    expect(await screen.findByText("证据已失效")).toBeTruthy();
    expect(screen.getByText("原执行：通过")).toBeTruthy();
    const reads = factsApi.gameTestFactList.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重新复核证据" }));
    await waitFor(() => expect(factsApi.gameTestFactList.mock.calls.length).toBeGreaterThan(reads));
    expect(checksApi.recheckGameArtifact).toHaveBeenCalledWith("p1", "run");
    expect(api.gameTestSave).not.toHaveBeenCalled();
  });
  it("展示登记边界、构建来源与统一测试事实", async () => {
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    expect(screen.getByTestId("game-manual-notice").textContent).toContain("手动登记（未接入引擎执行器）");
    expect(screen.getByTestId("build-source").textContent).toContain("手动登记");
    expect(screen.getByText("通过")).toBeTruthy();
    expect(factsApi.gameTestFactList).toHaveBeenCalledWith({ projectId: "p1", limit: 50, offset: 0 });
  });
  it("初次读取分别显示加载态，不提前显示空态和 0 条", async () => {
    const b = deferred<{ builds: GameBuild[] }>();
    const t = deferred<{ facts: GameTestFact[]; total: number }>();
    api.gameBuildList.mockReturnValueOnce(b.promise);
    factsApi.gameTestFactList.mockReturnValueOnce(t.promise);
    render(<GameBuildsPanel {...baseProps} />);
    expect(screen.getByText("正在加载构建记录…")).toBeTruthy();
    expect(screen.getByText("正在加载测试记录…")).toBeTruthy();
    expect(screen.queryByText(/暂无构建记录|暂无测试记录|· 0 条/)).toBeNull();
    await act(async () => b.resolve({ builds: [build] }));
    expect(screen.getByText("Windows")).toBeTruthy();
    expect(screen.getByText("正在加载测试记录…")).toBeTruthy();
    await act(async () => t.resolve({ facts: [], total: 0 }));
    expect(screen.getByText("暂无测试记录")).toBeTruthy();
  });
  it("构建失败独立重试，测试成功不被吞掉，错误不与空态混显", async () => {
    api.gameBuildList.mockRejectedValueOnce(new Error("构建离线"));
    render(<GameBuildsPanel {...baseProps} />);
    await screen.findByText("构建记录读取失败");
    expect(screen.getByText("主流程回归")).toBeTruthy();
    expect(screen.queryByText("暂无构建记录")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试读取构建记录" }));
    await screen.findByText("Windows");
    expect(factsApi.gameTestFactList).toHaveBeenCalledTimes(1);
  });
  it("测试失败独立呈现，刷新失败保留上次成功记录", async () => {
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    factsApi.gameTestFactList.mockRejectedValueOnce(new Error("测试离线"));
    fireEvent.click(screen.getByRole("button", { name: "刷新测试记录" }));
    await screen.findByText("测试记录刷新失败，保留上次读取的记录");
    expect(screen.getByText("主流程回归")).toBeTruthy();
    expect(screen.queryByText("暂无测试记录")).toBeNull();
  });
  it("测试首次失败不伪装成空列表", async () => {
    factsApi.gameTestFactList.mockRejectedValueOnce(new Error("读取失败"));
    render(<GameBuildsPanel {...baseProps} />);
    await screen.findByText("测试记录读取失败");
    expect(screen.queryByText("暂无测试记录")).toBeNull();
    expect(screen.getByText("Windows")).toBeTruthy();
  });
  it("同项目连续刷新仅接受最新构建响应", async () => {
    const old = deferred<{ builds: GameBuild[] }>();
    api.gameBuildList.mockReturnValueOnce(old.promise).mockResolvedValue({ builds: [{ ...build, target: "最新构建" }] });
    render(<GameBuildsPanel {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: "刷新构建记录" }));
    await screen.findByText("最新构建");
    await act(async () => old.resolve({ builds: [build] }));
    expect(screen.queryByText("Windows")).toBeNull();
    expect(screen.getByText("最新构建")).toBeTruthy();
  });
  it("同项目连续刷新忽略旧测试的成功与失败", async () => {
    const old = deferred<{ facts: GameTestFact[]; total: number }>();
    factsApi.gameTestFactList.mockReturnValueOnce(old.promise).mockResolvedValue({ facts: [{ ...fact, title: "最新测试" }], total: 1 });
    render(<GameBuildsPanel {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: "刷新测试记录" }));
    await screen.findByText("最新测试");
    await act(async () => old.reject(new Error("旧请求失败")));
    expect(screen.queryByText("旧请求失败")).toBeNull();
    expect(screen.getByText("最新测试")).toBeTruthy();
  });
  it("切项目忽略旧读取结果与旧错误", async () => {
    const old = deferred<{ builds: GameBuild[] }>();
    const oldTest = deferred<{ facts: GameTestFact[]; total: number }>();
    api.gameBuildList.mockReturnValueOnce(old.promise).mockResolvedValue({ builds: [{ ...build, projectId: "p2", target: "新项目构建" }] });
    factsApi.gameTestFactList.mockReturnValueOnce(oldTest.promise).mockResolvedValue({ facts: [{ ...fact, projectId: "p2", title: "新项目测试" }], total: 1 });
    const view = render(<GameBuildsPanel {...baseProps} />);
    view.rerender(<GameBuildsPanel {...baseProps} projectId="p2" />);
    await screen.findByText("新项目测试");
    await act(async () => { old.resolve({ builds: [build] }); oldTest.reject(new Error("旧项目错误")); });
    expect(screen.queryByText("Windows")).toBeNull();
    expect(screen.queryByText("旧项目错误")).toBeNull();
  });
  it("保存构建具有同步锁，编辑保留原登记时间", async () => {
    const request = deferred<unknown>();
    api.gameBuildSave.mockReturnValueOnce(request.promise);
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "编辑构建记录：Windows" }));
    const form = screen.getByRole("form", { name: "编辑构建记录" });
    fireEvent.change(within(form).getByRole("textbox", { name: "构建目标" }), { target: { value: "Android" } });
    fireEvent.submit(form); fireEvent.submit(form);
    expect(api.gameBuildSave).toHaveBeenCalledTimes(1);
    expect(api.gameBuildSave).toHaveBeenCalledWith(expect.objectContaining({ target: "Android", builtAt: build.builtAt }));
    expect(within(form).getByRole("button", { name: "取消" }).hasAttribute("disabled")).toBe(true);
    await act(async () => request.resolve({ build }));
    expect(screen.queryByRole("form")).toBeNull();
  });
  it("测试编辑使用原项目测试字段和原时间，重复提交只写一次", async () => {
    const request = deferred<unknown>();
    api.gameTestSave.mockReturnValueOnce(request.promise);
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "编辑测试记录：主流程回归" }));
    const form = screen.getByRole("form", { name: "编辑测试记录" });
    expect((within(form).getByRole("textbox", { name: "备注" }) as HTMLTextAreaElement).value).toBe("原始备注");
    fireEvent.submit(form); fireEvent.submit(form);
    expect(api.gameTestSave).toHaveBeenCalledTimes(1);
    expect(api.gameTestSave).toHaveBeenCalledWith(expect.objectContaining({ id: "t1", testedAt: testRecord.testedAt, summary: "3 项通过", defectCount: 0 }));
    await act(async () => request.resolve({ test: testRecord }));
  });
  it.each([false, true])("测试编辑入口失效时在测试区回落，尊重主动转移的焦点（%s）", async (movesFocus) => {
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    const refresh = deferred<{ facts: GameTestFact[]; total: number }>();
    factsApi.gameTestFactList.mockReturnValueOnce(refresh.promise);
    const opener = screen.getByRole("button", { name: "编辑测试记录：主流程回归" });
    opener.focus();
    fireEvent.click(opener);
    const form = screen.getByRole("form", { name: "编辑测试记录" });
    fireEvent.submit(form);
    await waitFor(() => expect(factsApi.gameTestFactList).toHaveBeenCalledTimes(2));

    const buildsList = screen.getByRole("list", { name: "构建记录列表" });
    if (movesFocus) buildsList.focus();
    await act(async () => refresh.resolve({ facts: [], total: 0 }));
    expect(opener.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      movesFocus ? buildsList : screen.getByRole("button", { name: "刷新测试记录" }),
    );
  });

  it("失败保存保留草稿与错误，校验拒绝负数缺陷", async () => {
    api.gameTestSave.mockRejectedValueOnce(new Error("保存失败"));
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "编辑测试记录：主流程回归" }));
    const form = screen.getByRole("form", { name: "编辑测试记录" });
    fireEvent.change(within(form).getByRole("spinbutton", { name: "缺陷数" }), { target: { value: "-1" } });
    fireEvent.submit(form);
    expect(api.gameTestSave).not.toHaveBeenCalled();
    expect(screen.getByText("缺陷数必须是 0 到 100000 的整数")).toBeTruthy();
    fireEvent.change(within(form).getByRole("spinbutton", { name: "缺陷数" }), { target: { value: "2" } });
    fireEvent.submit(form);
    await screen.findByText("保存失败");
    expect((within(form).getByRole("textbox", { name: "测试标题" }) as HTMLInputElement).value).toBe("主流程回归");
  });
  it("删除构建先确认，取消不写，确认期间拒绝重复操作", async () => {
    const request = deferred<unknown>();
    api.gameBuildDelete.mockReturnValueOnce(request.promise);
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "删除构建记录：Windows" }));
    expect(api.gameBuildDelete).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "删除构建记录？" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(api.gameBuildDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "删除构建记录：Windows" }));
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));
    expect(api.gameBuildDelete).toHaveBeenCalledExactlyOnceWith("b1");
    await act(async () => request.resolve({ ok: true }));
  });
  it("项目测试删除使用原记录 ID 并采用同一确认交互", async () => {
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "删除测试记录：主流程回归" }));
    expect(screen.getByRole("dialog", { name: "删除测试记录？" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));
    await waitFor(() => expect(api.gameTestDelete).toHaveBeenCalledExactlyOnceWith("t1"));
  });
  it("归档项目隐藏所有登记编辑删除，切到归档时关闭旧表单", async () => {
    const view = render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "登记构建" }));
    view.rerender(<GameBuildsPanel {...baseProps} archived />);
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: /登记构建|登记测试|编辑.*记录|删除.*记录/ })).toBeNull();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });
  it("旧项目保存完成不通知、不清除新项目草稿或触发旧刷新", async () => {
    const request = deferred<unknown>();
    api.gameBuildSave.mockReturnValueOnce(request.promise);
    const view = render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "编辑构建记录：Windows" }));
    fireEvent.submit(screen.getByRole("form"));
    api.gameBuildList.mockResolvedValue({ builds: [{ ...build, projectId: "p2", target: "新项目构建" }] });
    factsApi.gameTestFactList.mockResolvedValue({ facts: [], total: 0 });
    view.rerender(<GameBuildsPanel {...baseProps} projectId="p2" />);
    await screen.findByText("新项目构建");
    fireEvent.click(screen.getByRole("button", { name: "登记构建" }));
    await act(async () => request.resolve({ build }));
    expect(baseProps.onNotice).not.toHaveBeenCalled();
    expect(api.gameBuildList).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("form", { name: "登记构建" })).toBeTruthy();
  });
  it("明确呈现文件失效并反馈读取后消失的日志", async () => {
    api.gameBuildList.mockResolvedValue({ builds: [{ ...build, logPath: "D:\\missing.log", artifactPath: "D:\\build.zip", artifactExists: true }] });
    api.fsOpen.mockRejectedValue(new Error("文件不存在"));
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    expect(screen.getByText("日志文件已失效，请编辑记录更新路径。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开日志：Windows" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "打开产物：Windows" }));
    await screen.findByText(/打开产物失败.*文件不存在.*编辑路径后重试/);
  });
  it("构建多于 50 条时有界渲染并可分页", async () => {
    api.gameBuildList.mockResolvedValue({ builds: Array.from({ length: 101 }, (_, n) => ({ ...build, id: `b${n}`, target: `构建${n}` })) });
    const view = render(<GameBuildsPanel {...baseProps} />);
    await screen.findByText("构建0");
    expect(view.container.querySelectorAll("[data-build-id]")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "下一页构建" }));
    expect(screen.queryByText("构建0")).toBeNull();
    expect(screen.getByText("构建50")).toBeTruthy();
  });
  it("测试分页使用真实 offset，切页读取中不显示旧页", async () => {
    factsApi.gameTestFactList.mockResolvedValueOnce({ facts: Array.from({ length: 50 }, (_, n) => ({ ...fact, factId: `project_test:t${n}`, recordId: `t${n}`, title: `测试${n}` })), total: 101 });
    const next = deferred<{ facts: GameTestFact[]; total: number }>();
    factsApi.gameTestFactList.mockReturnValueOnce(next.promise);
    const view = render(<GameBuildsPanel {...baseProps} />);
    await screen.findByText("测试0");
    expect(view.container.querySelectorAll("[data-test-id]")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "下一页测试" }));
    expect(screen.queryByText("测试0")).toBeNull();
    expect(screen.getByText("正在加载测试记录…")).toBeTruthy();
    expect(factsApi.gameTestFactList).toHaveBeenLastCalledWith({ projectId: "p1", limit: 50, offset: 50 });
    await act(async () => next.resolve({ facts: [{ ...fact, title: "下一页测试事实" }], total: 101 }));
    expect(screen.getByText("下一页测试事实")).toBeTruthy();
  });
  it("对象运行只读，历史自动化不冒充受控执行，可定位对象验收", async () => {
    factsApi.gameTestFactList.mockResolvedValue({ facts: [{ ...fact, factId: "object_run:r1", recordKind: "object_run", recordId: "r1", objectId: "o1", source: "automated", trust: "legacy_unverified", projectTest: null }], total: 1 });
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    expect(screen.getByText(/历史来源未核实/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /编辑测试记录|删除测试记录/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看对象测试与验收" }));
    await screen.findByRole("dialog", { name: "对象测试与验收" });
    expect(objectDialog).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", initialObjectId: "o1", initialView: "quality" }));
  });
  it("事项读取失败不会吞掉台账数据，也不允许用未知关联创建", async () => {
    api.workspaceItemList.mockRejectedValue(new Error("事项离线"));
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    expect(screen.getByText("制作事项读取失败")).toBeTruthy();
    expect(screen.getByRole("button", { name: "登记构建" }).hasAttribute("disabled")).toBe(true);
  });
  it("关联构建失效仍显示，导入来源有对应标签", async () => {
    api.gameBuildList.mockResolvedValue({ builds: [{ ...build, source: "imported" }] });
    factsApi.gameTestFactList.mockResolvedValue({ facts: [{ ...fact, projectTest: { ...testRecord, buildExists: false } }], total: 1 });
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    expect(screen.getByText("构建（已删除）")).toBeTruthy();
    expect(screen.getByTestId("build-source").textContent).toContain("导入记录");
  });
  it("非游戏项目不发起请求", () => {
    render(<GameBuildsPanel {...baseProps} kind="novel" />);
    expect(screen.getByText("构建与测试模块仅对游戏项目开放。")).toBeTruthy();
    expect(api.gameBuildList).not.toHaveBeenCalled();
  });

  it("表单不能被其他登记操作覆盖，取消后恢复入口焦点与离开守卫", async () => {
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    const add = screen.getByRole("button", { name: "登记构建" });
    fireEvent.click(add);
    expect(dirtyModuleGuard()?.isDirty()).toBe(true);
    expect(screen.getByRole("button", { name: "登记测试" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(dirtyModuleGuard()).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it("删除失败时保留确认框和记录，并在框内反馈", async () => {
    api.gameTestDelete.mockRejectedValueOnce(new Error("删除失败"));
    render(<GameBuildsPanel {...baseProps} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "删除测试记录：主流程回归" }));
    fireEvent.click(screen.getByRole("button", { name: "删除记录" }));
    const dialog = screen.getByRole("dialog", { name: "删除测试记录？" });
    await within(dialog).findByText("删除失败");
    expect(screen.getByText("主流程回归")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "删除记录" }).hasAttribute("disabled")).toBe(false);
  });
});
