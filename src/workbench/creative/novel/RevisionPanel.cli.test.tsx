/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { revisionListFixture } from "./revisionCliFixtures";
import type { NovelRevisionDiff } from "./revisionsReview";
const snapshotHash = "a".repeat(64);
const currentHash = "b".repeat(64);
function exactList(revision = 7, historyRevision = 3, bodyHash = currentHash) {
  const list = revisionListFixture(revision, historyRevision);
  return { ...list, chapter: { ...list.chapter, contentSha256: bodyHash },
    revisions: list.revisions.map(row => ({ ...row, contentSha256: snapshotHash })) };
}
function exactDiff(bodyHash = currentHash): NovelRevisionDiff {
  return {from:{revisionId:"r1", revisionNo:1, contentSha256:snapshotHash, label:"旧版", wordCount:3, charCount:3},
    to:{revisionId:null, revisionNo:null, contentSha256:bodyHash, label:"当前", wordCount:4, charCount:4},
    stats:{equal:0,added:0,removed:0,changed:1},lines:[{kind:"changed",oldLine:1,newLine:1,oldText:"旧稿",newText:"新稿"}]};
}
function emptyImpact(diff: NovelRevisionDiff) {
  return {projectId:"p1",chapterId:"ch1",from:diff.from,to:diff.to,changedLines:diff.lines,
    candidates:[],coverage:"chapter_links_only",truncated:false,uncertainty:"关联不代表事实变化。"};
}
const api=vi.hoisted(()=>({novelChapterList:vi.fn(),novelVolumeList:vi.fn(),novelReviewSnapshot:vi.fn(),novelManuscriptRevisionList:vi.fn(),novelManuscriptRevisionGet:vi.fn(),novelManuscriptRevisionDiff:vi.fn(),novelManuscriptRevisionCreate:vi.fn(),novelManuscriptRevisionRestore:vi.fn(),novelManuscriptRevisionDelete:vi.fn()}));
const impact = vi.hoisted(() => vi.fn());
vi.mock("./manuscriptIpc", async (original) => ({
  ...await original<typeof import("./manuscriptIpc")>(),
  novelManuscriptRevisionImpactPreview: impact,
}));
vi.mock("./ipc",()=>api);vi.mock("../../../hooks/useMainUiVisible",()=>({useFullViewVisible:()=>true}));
import { RevisionPanel } from "./RevisionPanel";
const props={projectId:"p1",projectName:"小说",kind:"novel" as const,archived:false,rootPath:null,rootExists:false,devProjectId:null,onNotice:vi.fn(),switchModule:vi.fn()};
function publish(id:string,kind="novel.manuscript_revision") {
  act(()=>useAgentOperationsStore.setState({recent:[{id,resourceKind:kind,projectId:"p1",status:"committed"} as AgentOperation]}));
}
beforeEach(()=>{
  vi.resetAllMocks();useAgentOperationsStore.setState({recent:[]});
  api.novelChapterList.mockResolvedValue({chapters:[{id:"ch1",projectId:"p1",volumeId:null,title:"第一章",wordCount:4,sortOrder:0,createdAt:"2026-12-02",updatedAt:"2026-12-02"}]});
  api.novelVolumeList.mockResolvedValue({volumes:[]});api.novelReviewSnapshot.mockResolvedValue({rounds:[],issues:[],history:[],summary:{}});
  api.novelManuscriptRevisionList.mockResolvedValue(revisionListFixture());
  api.novelManuscriptRevisionDiff.mockResolvedValue({from:{label:"历史"},to:{label:"当前"},stats:{equal:0,added:0,removed:0,changed:0},lines:[]});
});afterEach(cleanup);

it("外部正文 Operation 会重载列表和当前对比",async()=>{
  render(<RevisionPanel {...props}/>);await screen.findByRole("button",{name:/新建快照/});
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(1));
  api.novelManuscriptRevisionList.mockResolvedValue(revisionListFixture(8));publish("revision-body-change","novel.chapter");
  await waitFor(()=>expect(api.novelManuscriptRevisionList).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(2));
});
it("编辑快照备注时外部更新不清空草稿，提交仍携带原正文版本",async()=>{
  render(<RevisionPanel {...props}/>);const open=await screen.findByRole("button",{name:/新建快照/});
  await waitFor(()=>expect(open.hasAttribute("disabled")).toBe(false));fireEvent.click(open);
  fireEvent.change(screen.getByLabelText(/快照备注/),{target:{value:"作者备注"}});
  api.novelManuscriptRevisionList.mockResolvedValue(revisionListFixture(8));publish("revision-body-during-draft","novel.chapter");
  api.novelManuscriptRevisionCreate.mockRejectedValue(new Error("正文版本冲突"));
  fireEvent.click(screen.getByRole("button",{name:"创建快照"}));
  await screen.findByText("正文版本冲突");
  expect(api.novelManuscriptRevisionCreate).toHaveBeenCalledWith("p1","ch1",{source:"manual",note:"作者备注"},7);
  expect((screen.getByLabelText(/快照备注/) as HTMLInputElement).value).toBe("作者备注");
});

it("合章后实际目录移除候选目标，即使源章版本不变也不进入历史章", async () => {
  const rows = ["ch1", "ch2"].map((id, sortOrder) => ({
    id, projectId:"p1", volumeId:null, title:id==="ch1"?"第一章":"第二章", wordCount:4, sortOrder,
    createdAt:"2026-12-02", updatedAt:"2026-12-02",
  }));
  api.novelChapterList.mockResolvedValue({chapters:rows});
  api.novelManuscriptRevisionList.mockResolvedValue(exactList());
  const diff = exactDiff();
  api.novelManuscriptRevisionDiff.mockResolvedValue(diff);
  const oldResult = {projectId:"p1",chapterId:"ch1",from:diff.from,to:diff.to,changedLines:diff.lines,
    candidates:[{kind:"character",entityId:"person",title:"关联人物",referenceKind:"entity_ref",referenceId:"ref1",role:"",
      sourceKind:"character",sourceId:"person",sourceReferenceId:"ref1",laterChapterId:"ch2",laterChapterTitle:"第二章",
      laterReferenceKind:"entity_ref",laterReferenceId:"ref2",laterRole:""}],
    coverage:"chapter_links_only",truncated:false,uncertainty:"关联不代表事实变化。"};
  impact.mockResolvedValue(oldResult);
  render(<RevisionPanel {...props}/>);
  await screen.findByRole("button",{name:"后续章：第二章"});
  expect(impact).toHaveBeenCalledTimes(1);
  expect(impact).toHaveBeenCalledWith("p1","ch1",diff);
  api.novelChapterList.mockResolvedValue({chapters:rows.slice(0,1)});
  publish("merge-retired-ch2","novel.chapter");
  await screen.findByText("关联已变化，请重新分析。");
  await waitFor(()=>expect(screen.queryByRole("button",{name:"第二章"})).toBeNull());
  expect(screen.queryByRole("button",{name:"后续章：第二章"})).toBeNull();
  // Defensive readback guard: even if a stale response repeats the original candidates,
  // the retired ID from the current authoritative catalog is never clickable.
  fireEvent.click(screen.getByRole("button",{name:"重新分析"}));
  expect(await screen.findByText("后续章已不在有效目录，请重新分析。")).toBeTruthy();
  expect(screen.queryByRole("button",{name:"后续章：第二章"})).toBeNull();
  expect(api.novelManuscriptRevisionList).not.toHaveBeenCalledWith("p1","ch2");
});

it("实际作者版本差异完成后才自动分析；同一版本对刷新不重读，手工刷新与新版本对仍可分析", async () => {
  const initial = exactDiff();
  let finishDiff!: (diff: NovelRevisionDiff) => void;
  api.novelManuscriptRevisionList.mockResolvedValue(exactList());
  api.novelManuscriptRevisionDiff.mockImplementationOnce(() => new Promise<NovelRevisionDiff>(resolve => { finishDiff=resolve; }));
  api.novelManuscriptRevisionDiff.mockResolvedValue(initial);
  impact.mockResolvedValue(emptyImpact(initial));
  render(<RevisionPanel {...props}/>);
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(1));
  expect(impact).not.toHaveBeenCalled();
  expect(screen.queryByRole("region",{name:"改稿影响分析"})).toBeNull();
  await act(async()=>{finishDiff(initial);});
  await screen.findByText("1 处差异 · 0 条待核对关联");
  expect(impact).toHaveBeenCalledTimes(1);
  expect(impact).toHaveBeenLastCalledWith("p1","ch1",initial);

  // Only history metadata changes: useRevisionData drops and refetches the diff.
  api.novelManuscriptRevisionList.mockResolvedValue(exactList(7,4));
  publish("same-pair-history-refresh");
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(2));
  const refresh = await screen.findByRole("button",{name:"分析影响"});
  expect(impact).toHaveBeenCalledTimes(1);
  fireEvent.click(refresh);
  await screen.findByText("1 处差异 · 0 条待核对关联");
  expect(impact).toHaveBeenCalledTimes(2);

  // A genuinely new current content hash produces a different exact pair.
  const changedHash = "c".repeat(64);
  const changed = exactDiff(changedHash);
  api.novelManuscriptRevisionList.mockResolvedValue(exactList(8,4,changedHash));
  api.novelManuscriptRevisionDiff.mockResolvedValue(changed);
  impact.mockResolvedValue(emptyImpact(changed));
  publish("actual-next-version","novel.chapter");
  await waitFor(()=>expect(impact).toHaveBeenCalledTimes(3));
  expect(impact).toHaveBeenLastCalledWith("p1","ch1",changed);
  await screen.findByText("1 处差异 · 0 条待核对关联");
  expect(api.novelManuscriptRevisionCreate).not.toHaveBeenCalled();
  expect(api.novelManuscriptRevisionRestore).not.toHaveBeenCalled();
});

it.each(["same-hash","wrong-id","wrong-hash","incomplete-hash"] as const)(
  "不完整或非实际版本对不会触发自动分析：%s", async kind => {
    const equal = kind === "same-hash";
    const list = exactList(7,3,equal?snapshotHash:currentHash);
    const diff = exactDiff(equal?snapshotHash:currentHash);
    if (equal) {
      diff.stats={equal:1,added:0,removed:0,changed:0};
      diff.lines=[{kind:"equal",oldLine:1,newLine:1,oldText:"旧稿",newText:"旧稿"}];
    }
    if (kind === "wrong-id") diff.from.revisionId="other-revision";
    if (kind === "wrong-hash") diff.to.contentSha256="c".repeat(64);
    if (kind === "incomplete-hash") diff.from.contentSha256=list.revisions[0].contentSha256="unknown";
    api.novelManuscriptRevisionList.mockResolvedValue(list);
    api.novelManuscriptRevisionDiff.mockResolvedValue(diff);
    render(<RevisionPanel {...props}/>);
    await screen.findByRole("button",{name:"分析影响"});
    await act(async()=>{await Promise.resolve();});
    expect(impact).not.toHaveBeenCalled();
    expect(api.novelManuscriptRevisionCreate).not.toHaveBeenCalled();
  },
);

it("明确切换历史快照对比只读取该版本对一次，返回当前正文不会重复自动分析", async () => {
  const latestHash = "d".repeat(64);
  const list = exactList();
  const latest = { ...list.revisions[0], id:"r2", revisionNo:2, contentSha256:latestHash };
  list.revisions.unshift(latest);
  list.chapter.revisionCount=2;
  const current = exactDiff();
  current.from={...current.from,revisionId:"r2",revisionNo:2,contentSha256:latestHash};
  const historic: NovelRevisionDiff={...current,to:{...current.to,revisionId:"r1",revisionNo:1,contentSha256:snapshotHash}};
  api.novelManuscriptRevisionList.mockResolvedValue(list);
  api.novelManuscriptRevisionDiff.mockImplementation((_p:string,_ch:string,_base:string,target:string|null) =>
    Promise.resolve(target==="r1"?historic:current));
  impact.mockImplementation((_p:string,_ch:string,diff:NovelRevisionDiff)=>Promise.resolve(emptyImpact(diff)));
  render(<RevisionPanel {...props}/>);
  await screen.findByText("1 处差异 · 0 条待核对关联");
  expect(impact).toHaveBeenCalledTimes(1);
  expect(impact).toHaveBeenLastCalledWith("p1","ch1",current);
  async function compare(label: string) {
    const select=screen.getByRole<HTMLButtonElement>("combobox",{name:"对比目标版本"});
    await waitFor(()=>expect(select.disabled).toBe(false));
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("option",{name:label}));
  }
  await compare("第 1 版 · 手动快照");
  await waitFor(()=>expect(impact).toHaveBeenCalledTimes(2));
  expect(impact).toHaveBeenLastCalledWith("p1","ch1",historic);
  await screen.findByText("1 处差异 · 0 条待核对关联");
  await compare("当前正文");
  await waitFor(()=>expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1","ch1","r2",null));
  await screen.findByRole("button",{name:"分析影响"});
  expect(impact).toHaveBeenCalledTimes(2);
});
