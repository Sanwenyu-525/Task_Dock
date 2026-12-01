/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { revisionListFixture } from "./revisionCliFixtures";
const api=vi.hoisted(()=>({novelChapterList:vi.fn(),novelVolumeList:vi.fn(),novelReviewSnapshot:vi.fn(),novelManuscriptRevisionList:vi.fn(),novelManuscriptRevisionGet:vi.fn(),novelManuscriptRevisionDiff:vi.fn(),novelManuscriptRevisionCreate:vi.fn(),novelManuscriptRevisionRestore:vi.fn(),novelManuscriptRevisionDelete:vi.fn()}));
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
