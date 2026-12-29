/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelRevisionDiff } from "./manuscriptTypes";
import type { RevisionImpactPreview } from "./manuscriptIpc";
import type { AgentOperation } from "../../../lib/bridge";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { StrictMode } from "react";
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

const transport = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: transport }));
import { RevisionImpactPanel } from "./RevisionImpactPanel";

function diff(hash = "new"): NovelRevisionDiff {
  return {
    from: { revisionId: "rev-a", revisionNo: 1, label: "旧版", wordCount: 2, charCount: 2, contentSha256: "old" },
    to: { revisionId: null, revisionNo: null, label: "当前", wordCount: 2, charCount: 2, contentSha256: hash },
    stats: { equal: 0, added: 0, removed: 0, changed: 1 },
    lines: [{ kind: "changed", oldLine: 1, newLine: 1, oldText: "旧灯", newText: "新灯" }],
  };
}
function result(projectId = "p", chapterId = "c", current = diff()): RevisionImpactPreview {
  return {
    projectId, chapterId, from: current.from, to: current.to,
    changedLines: current.lines,
    candidates: [{
      kind: "character", entityId: "person", title: "小灯", referenceKind: "entity_ref", referenceId: "r1", role: "",
      sourceKind: "character", sourceId: "person", sourceReferenceId: "r1",
      laterChapterId: "later", laterChapterTitle: "后篇", laterReferenceKind: "entity_ref", laterReferenceId: "r2", laterRole: "",
    }],
    coverage: "chapter_links_only", truncated: false, uncertainty: "关联不代表事实变化。",
  };
}
// Mirror the key used by RevisionPanel so a project/compare change destroys the old view.
function scoped(projectId: string, chapterId: string, current: NovelRevisionDiff, locate = vi.fn(),
  active = [chapterId, "later"], autoAnalyze = false) {
  return <RevisionImpactPanel key={JSON.stringify([projectId, chapterId, current.from.revisionId, current.to.revisionId,
    current.from.contentSha256, current.to.contentSha256])} projectId={projectId} chapterId={chapterId} diff={current}
    activeChapterIds={new Set(active)} onOpenChapter={locate} autoAnalyze={autoAnalyze} />;
}

describe("修订影响分析真实入口", () => {
  function publish(id: string, patch: Partial<AgentOperation> = {}) {
    const op = { id, projectId: "p", resourceKind: "novel.character", status: "committed", ...patch } as AgentOperation;
    act(() => useAgentOperationsStore.setState(state => ({ recent: [...state.recent.filter(row => row.id !== id), op] })));
  }
  beforeEach(() => { transport.mockReset(); useAgentOperationsStore.setState({ recent: [] }); });
  afterEach(() => { cleanup(); useAgentOperationsStore.setState({ recent: [] }); });

  it("只在主动请求时传入确切版本哈希，显示候选证据并定位真实后续章", async () => {
    const locate = vi.fn();
    transport.mockResolvedValue({ ...result(), truncated: true });
    render(scoped("p", "c", diff(), locate));
    expect(transport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect(transport).toHaveBeenCalledWith("novel_manuscript_revision_impact_preview", {
      projectId: "p", chapterId: "c", fromRevisionId: "rev-a", toRevisionId: null,
      expectedFromSha256: "old", expectedToSha256: "new",
    });
    expect(await screen.findByText("人物 · 小灯")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("未完整展示");
    expect(screen.getByText("关联不代表事实变化。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "后续章：后篇" }));
    expect(locate).toHaveBeenCalledExactlyOnceWith("later");
  });

  it("shows actual outline, viewpoint and location reference labels as candidates", async () => {
    const base = result();
    const original = base.candidates[0];
    transport.mockResolvedValue({ ...base, candidates: [
      { ...original, kind: "outline_node", title: "伏笔大纲", referenceKind: "outline_chapter", referenceId: "node", laterChapterId: null },
      { ...original, kind: "character", title: "叙述者", referenceKind: "scene_pov", referenceId: "pov", laterChapterId: null },
      { ...original, kind: "worldview", title: "河口", referenceKind: "event_presentation_location", referenceId: "event", laterChapterId: null },
    ] });
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect(await screen.findByText("大纲 · 伏笔大纲")).toBeTruthy();
    expect(screen.getByText("大纲章节")).toBeTruthy();
    expect(screen.getByText("视角人物")).toBeTruthy();
    expect(screen.getByText("呈现事件地点")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /后续章/ })).toBeNull();
  });

  it("无关联不声称无影响，哈希变化但无行差异有独立提示", async () => {
    transport.mockResolvedValueOnce({ ...result(), candidates: [], coverage: "no_link_evidence" })
      .mockResolvedValueOnce({ ...result(), changedLines: [], candidates: [], coverage: "hash_changed_without_line_diff" });
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect(await screen.findByText("没有找到有效关联证据，不代表没有影响。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
    expect(await screen.findByText("哈希变化但未检测到行级差异，无法判断影响。")).toBeTruthy();
  });

  it.each([
    ["其他项目", { ...result(), projectId: "other" }],
    ["其他章节", { ...result(), chapterId: "other" }],
    ["旧哈希", result("p", "c", diff("obsolete"))],
  ])("拒绝显示%s的结果，并允许重试", async (_label, response) => {
    transport.mockResolvedValueOnce(response).mockResolvedValueOnce(result());
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect((await screen.findByRole("alert")).textContent).toContain("当前版本不一致");
    expect(screen.queryByText("人物 · 小灯")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect(await screen.findByText("人物 · 小灯")).toBeTruthy();
  });

  it("提交实际关联变更后旧候选失效；别项目、进行中和无关类型不误触发", async () => {
    transport.mockResolvedValueOnce(result()).mockResolvedValueOnce({ ...result(), candidates: [], coverage: "no_link_evidence" });
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    await screen.findByText("人物 · 小灯");
    publish("other", { projectId: "q" });
    publish("apply", { status: "running" });
    publish("task", { resourceKind: "task" });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    expect(screen.getByText("人物 · 小灯")).toBeTruthy();
    publish("apply");
    await screen.findByText("关联已变化，请重新分析。");
    expect(screen.queryByText("人物 · 小灯")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
    expect(await screen.findByText("没有找到有效关联证据，不代表没有影响。")).toBeTruthy();
  });

  it("关联提交发生在请求中时，迟到结果在事件去抖前即拒绝", async () => {
    let release!: (data: RevisionImpactPreview) => void;
    transport.mockImplementationOnce(() => new Promise<RevisionImpactPreview>(resolve => { release = resolve; }));
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    publish("merged", { resourceKind: "novel.chapter" });
    await act(async () => release(result()));
    expect(await screen.findByText("关联已变化，请重新分析。")).toBeTruthy();
    expect(screen.queryByText("人物 · 小灯")).toBeNull();
  });

  it("关联提交去抖窗口内也不允许从已过期证据跳转", async () => {
    const locate=vi.fn();transport.mockResolvedValue(result());
    render(scoped("p","c",diff(),locate));
    fireEvent.click(screen.getByRole("button",{name:"分析影响"}));
    await screen.findByRole("button",{name:"后续章：后篇"});
    publish("just-committed");
    fireEvent.click(screen.getByRole("button",{name:"后续章：后篇"}));
    expect(locate).not.toHaveBeenCalled();
    expect(await screen.findByText("关联已变化，请重新分析。")).toBeTruthy();
  });
  it("本章失效期间的在途结果不会在章节恢复后重新显示",async()=>{
    let finish!: (value:RevisionImpactPreview)=>void;
    transport.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const locate=vi.fn(), view=render(scoped("p","c",diff(),locate));
    fireEvent.click(screen.getByRole("button",{name:"分析影响"}));
    view.rerender(scoped("p","c",diff(),locate,["later"]));
    await act(async()=>finish(result()));
    view.rerender(scoped("p","c",diff(),locate,["c","later"]));
    expect(screen.queryByText("人物 · 小灯")).toBeNull();
    expect(screen.getByText("关联已变化，请重新分析。")).toBeTruthy();
    transport.mockResolvedValueOnce(result());
    fireEvent.click(screen.getByRole("button",{name:"重新分析"}));
    expect(await screen.findByText("人物 · 小灯")).toBeTruthy();
  });
  it("有效目录已移除后续章时即使版本未变也不允许跳入历史章", async () => {
    const locate = vi.fn();
    transport.mockResolvedValue(result());
    const view = render(scoped("p", "c", diff(), locate));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    await screen.findByRole("button", { name: "后续章：后篇" });
    view.rerender(scoped("p", "c", diff(), locate, ["c"]));
    expect(screen.queryByRole("button", { name: "后续章：后篇" })).toBeNull();
    expect(screen.getByText("后续章已不在有效目录，请重新分析。")).toBeTruthy();
    expect(locate).not.toHaveBeenCalled();
  });

  it("同哈希但返回其他历史版本身份时不展示候选", async () => {
    transport.mockResolvedValue({ ...result(), from: { ...result().from, revisionId: "different-revision" } });
    render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect((await screen.findByRole("alert")).textContent).toContain("当前版本不一致");
    expect(screen.queryByText("人物 · 小灯")).toBeNull();
  });

  it("跨项目/比较切换时忽略迟到结果，不覆盖新页面", async () => {
    let release!: (data: RevisionImpactPreview) => void;
    transport.mockImplementationOnce(() => new Promise<RevisionImpactPreview>((resolve) => { release = resolve; }));
    transport.mockResolvedValueOnce({ ...result("next", "c2", diff("new2")), candidates: [], coverage: "no_link_evidence" });
    const view = render(scoped("p", "c", diff()));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    expect(screen.getByRole("button", { name: "分析中…" }).hasAttribute("disabled")).toBe(true);
    view.rerender(scoped("next", "c2", diff("new2")));
    fireEvent.click(screen.getByRole("button", { name: "分析影响" }));
    await screen.findByText("没有找到有效关联证据，不代表没有影响。");
    await act(async () => release(result()));
    await waitFor(() => expect(screen.queryByText("人物 · 小灯")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("verified auto analysis runs once in StrictMode and remains manually refreshable after invalidation", async () => {
    transport.mockResolvedValue(result());
    const view = render(<StrictMode>{scoped("p", "c", diff(), vi.fn(), ["c", "later"], true)}</StrictMode>);
    await screen.findByText(/小灯/);
    expect(transport).toHaveBeenCalledTimes(1);
    view.rerender(<StrictMode>{scoped("p", "c", diff(), vi.fn(), ["c", "later"], true)}</StrictMode>);
    await act(async () => {});
    expect(transport).toHaveBeenCalledTimes(1);
    publish("post-auto-invalidate");
    await screen.findByText("关联已变化，请重新分析。");
    expect(transport).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", {name: "重新分析"}));
    await screen.findByText(/小灯/);
    expect(transport).toHaveBeenCalledTimes(2);
  });

});
