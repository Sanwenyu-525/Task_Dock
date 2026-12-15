// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "../../../../lib/collab";
import { AppError } from "../../../../lib/errors";
import { lifecycleItem, FIXTURE_TIME } from "./lifecycleFixtures.testHelpers";
const api = vi.hoisted(() => ({ writeLifecycleIssue: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn(), collabIssueList: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), writeLifecycleIssue: api.writeLifecycleIssue,
  queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet, collabIssueList: api.collabIssueList,
}));
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";

function issue(id="issue-a", projectId="plan-a"): Issue {
  return { id, projectId, kind:"feature",title:"原始需求",description:"",impact:"",priority:"P1",status:"open",acceptance:"",
    reproSteps:[],expectedResult:null,actualResult:null,environment:null,relatedFiles:[],resolution:"",assignee:"",dedupeKey:"",
    sourceAgent:"",sourceSession:"",source:"human",revision:3,createdBy:"human",updatedBy:"human",createdAt:FIXTURE_TIME,updatedAt:FIXTURE_TIME };
}
function detail(action:string) {
  const item = lifecycleItem(); item.actions=[{id:action,enabled:true}];
  return {item, description:"",relations:[],relationsTruncated:false};
}
beforeEach(() => {
  vi.resetAllMocks(); api.collabIssueGet.mockResolvedValue({issue:issue(),evidence:[],links:[],plans:[]});
  api.writeLifecycleIssue.mockResolvedValue(issue());
});
afterEach(cleanup);
describe("人工处置与失败回归恢复", () => {
  it.each([["close","关闭工作项"],["reject","登记分诊拒绝"],["reopen","重新打开"]])("%s 先收集具体理由，再发专门动作", async (action,label) => {
    const user=userEvent.setup(); const data=detail(action); const changed=vi.fn();
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={changed} />);
    await user.click(await screen.findByRole("button",{name:label}));
    const dialog=screen.getByRole("dialog",{name:label}); const confirm=within(dialog).getByRole("button",{name:action === "reject" ? "拒绝并关闭" : "确认"});
    expect(confirm).toHaveProperty("disabled",true);
    if(action==="reject") expect(within(dialog).getByText(/不代表功能完成或验收通过/)).toBeTruthy();
    await user.type(within(dialog).getByRole("textbox",{name:"处置理由"}),"人工核对后的具体决定");
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await user.click(confirm);
    await waitFor(()=>expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,3,{kind:action,reason:"人工核对后的具体决定"}));
    expect(changed).toHaveBeenCalled();
  });
  it("重新打开遇到版本冲突保留回归说明，读取最新版本后使用新 revision", async () => {
    const user=userEvent.setup(); const data=detail("reopen");
    api.writeLifecycleIssue.mockRejectedValueOnce(new AppError("工作项已更新",{code:"CONFLICT"})).mockResolvedValue(issue());
    api.queryLifecycleObject.mockResolvedValue({...data,item:{...data.item,nativeRevision:4}});
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} />);
    await user.click(screen.getByRole("button",{name:"重新打开"}));
    const dialog=screen.getByRole("dialog",{name:"重新打开"});
    await user.type(within(dialog).getByRole("textbox",{name:"处置理由"}),"回归仍可复现");
    await user.click(within(dialog).getByRole("button",{name:"确认"}));
    await user.click(await screen.findByRole("button",{name:"读取最新版本并保留输入"}));
    expect(within(dialog).getByRole("textbox",{name:"处置理由"})).toHaveProperty("value","回归仍可复现");
    await user.click(within(dialog).getByRole("button",{name:"确认"}));
    await waitFor(()=>expect(api.writeLifecycleIssue).toHaveBeenLastCalledWith(data.item.ref,4,{kind:"reopen",reason:"回归仍可复现"}));
  });
  it("重复关系必须选择具体同计划目标并带双端 revision，不会提交通用状态修改", async () => {
    const user=userEvent.setup(); const data=detail("duplicate");
    api.collabIssueList.mockResolvedValue({items:[issue(),issue("foreign","other-plan"),issue("original")],total:3,page:1,pageSize:100});
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} />);
    await user.click(screen.getByRole("button",{name:"标记重复关系"}));
    const dialog=screen.getByRole("dialog",{name:"标记重复关系"});
    await user.type(within(dialog).getByRole("textbox",{name:"处置理由"}),"同一原始问题的重复输入");
    expect(within(dialog).getByRole("button",{name:"标记重复"})).toHaveProperty("disabled",true);
    await user.click(within(dialog).getByRole("combobox",{name:"重复指向的工作项"}));
    await user.click(await screen.findByRole("option",{name:"需求 · 原始需求"}));
    await user.click(within(dialog).getByRole("button",{name:"标记重复"}));
    await waitFor(()=>expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,3,{kind:"duplicate",reason:"同一原始问题的重复输入",
      target:{workspaceProjectId:"root-a",planningProjectId:"plan-a",kind:"issue",id:"original"},expectedTargetRevision:3}));
  });
});
