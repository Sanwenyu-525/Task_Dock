/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
const api=vi.hoisted(()=>({novelStoryThreadSnapshot:vi.fn(),novelStoryThreadSave:vi.fn(),novelStoryThreadLinksSet:vi.fn(),novelStoryThreadDelete:vi.fn(),
  novelStoryThreadDeleteImpact:vi.fn(),
  novelChapterList:vi.fn(),novelCharacterList:vi.fn(),novelScenePlanningSnapshot:vi.fn(),novelTimelineSnapshot:vi.fn(),novelStoryPlanningSnapshot:vi.fn()}));
vi.mock("./ipc",()=>api);
vi.mock("../../../hooks/useMainUiVisible",()=>({useFullViewVisible:()=>true}));
import { StoryThreadPanel } from "./StoryThreadPanel";
const thread={id:"t1",projectId:"p1",threadKind:"clue",title:"钥匙",description:"旧稿",status:"planned",importance:3,
  expectedPayoff:"",actualPayoff:"",createdAt:"2026-12-01",updatedAt:"2026-12-01",revision:1};
const props={projectId:"p1",projectName:"小说",kind:"novel" as const,archived:false,rootPath:null,rootExists:false,devProjectId:null,onNotice:vi.fn(),switchModule:vi.fn()};
function snapshot(threads=[thread]) {return {threads,links:[],statusHistory:[],warnings:[]};}
function publish(id:string,resourceKind="novel.story_thread") {
  act(()=>useAgentOperationsStore.setState({recent:[{id,resourceKind,projectId:"p1",status:"committed"} as AgentOperation]}));
}
beforeEach(()=>{
  vi.resetAllMocks();useAgentOperationsStore.setState({recent:[]});
  api.novelStoryThreadSnapshot.mockResolvedValue(snapshot());
  api.novelChapterList.mockResolvedValue({chapters:[]});api.novelCharacterList.mockResolvedValue({characters:[],total:0});
  api.novelScenePlanningSnapshot.mockResolvedValue({scenes:[]});api.novelTimelineSnapshot.mockResolvedValue({events:[]});
  api.novelStoryPlanningSnapshot.mockResolvedValue({plotlines:[],nodes:[]});
});
afterEach(cleanup);

it("旧后端返回普通快照时无法确认删除", async () => {
  api.novelStoryThreadDeleteImpact.mockResolvedValue(snapshot());
  render(<StoryThreadPanel {...props} />);
  await screen.findByRole("heading", { name: "钥匙" });
  fireEvent.click(screen.getByRole("button", { name: "删除条目" }));
  await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("未取得当前线索的删除影响")));
  expect(screen.queryByRole("dialog", { name: "删除伏笔/线索？" })).toBeNull();
  expect(api.novelStoryThreadDelete).not.toHaveBeenCalled();
});

it("CLI Operation 刷新保留表单；冲突后明确放弃才读取最新版本",async()=>{
  render(<StoryThreadPanel {...props}/>);
  await screen.findByRole("heading",{name:"钥匙"});
  fireEvent.change(screen.getByLabelText("条目标题"),{target:{value:"本地草稿"}});
  api.novelStoryThreadSnapshot.mockResolvedValue(snapshot([{...thread,title:"CLI 新标题",revision:2}]));
  publish("thread-cli-update");
  await waitFor(()=>expect(api.novelStoryThreadSnapshot).toHaveBeenCalledTimes(2));
  expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("本地草稿");
  api.novelStoryThreadSave.mockRejectedValue(new Error("版本冲突"));
  fireEvent.click(screen.getByRole("button",{name:"保存条目"}));
  await screen.findByText("版本冲突");
  expect(api.novelStoryThreadSave).toHaveBeenCalledWith("p1",expect.objectContaining({title:"本地草稿"}),"t1",1);
  fireEvent.click(screen.getByRole("button",{name:"放弃草稿并读取最新"}));
  expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("CLI 新标题");
});
it("CLI 删除后保留可复制草稿，保存被禁用，用户可明确放弃失效条目",async()=>{
  render(<StoryThreadPanel {...props}/>);
  await screen.findByRole("heading",{name:"钥匙"});
  fireEvent.change(screen.getByLabelText("条目标题"),{target:{value:"不丢失的内容"}});
  api.novelStoryThreadSnapshot.mockResolvedValue(snapshot([]));publish("thread-cli-delete");
  await screen.findByText("条目已被删除，草稿仍保留");
  expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("不丢失的内容");
  expect(screen.getByRole("button",{name:"保存条目"}).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button",{name:"放弃草稿并读取最新"}));
  await screen.findByText("还没有伏笔与线索");
  expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
});

it("CLI剧情线删除刷新伏笔弱引用，保留原始证据与未保存草稿",async()=>{
  const link={id:"link-plot",projectId:"p1",threadId:"t1",role:"related",targetType:"plotline",targetId:"plot-1",targetName:"主线",invalid:false,note:"原始证据",createdAt:"t"};
  api.novelStoryThreadSnapshot.mockResolvedValue({...snapshot(),links:[link]});
  api.novelStoryPlanningSnapshot.mockResolvedValue({plotlines:[{id:"plot-1",name:"主线"}],nodes:[]});
  render(<StoryThreadPanel {...props}/>);
  await screen.findByRole("heading",{name:"钥匙"});
  fireEvent.change(screen.getByLabelText("条目标题"),{target:{value:"伏笔草稿"}});
  api.novelStoryThreadSnapshot.mockResolvedValue({...snapshot(),links:[{...link,invalid:true,targetName:"已删除剧情线"}]});
  api.novelStoryPlanningSnapshot.mockResolvedValue({plotlines:[],nodes:[]});
  publish("plotline-cli-delete","novel.plotlines");
  await screen.findByText("1 条关联的目标已不存在");
  expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("伏笔草稿");
  expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
  expect(api.novelStoryThreadLinksSet).not.toHaveBeenCalled();
});
