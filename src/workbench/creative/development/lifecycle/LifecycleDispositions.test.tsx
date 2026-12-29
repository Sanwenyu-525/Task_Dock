// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "../../../../lib/collab";
import { AppError } from "../../../../lib/errors";
import { lifecycleItem, FIXTURE_TIME } from "./lifecycleFixtures.testHelpers";
const api = vi.hoisted(() => ({ checkRequirementClose: vi.fn(), writeLifecycleIssue: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn(), collabIssueList: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), writeLifecycleIssue: api.writeLifecycleIssue,
  queryLifecycleObject: api.queryLifecycleObject, checkRequirementClose: api.checkRequirementClose,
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
  localStorage.clear();
  vi.resetAllMocks(); api.collabIssueGet.mockResolvedValue({issue:issue(),evidence:[],links:[],plans:[]});
  api.writeLifecycleIssue.mockResolvedValue(issue());
  api.checkRequirementClose.mockResolvedValue({issueId:"issue-a",revision:3,version:"clear",blocked:false,features:[]});
});
afterEach(cleanup);
describe("人工处置与失败回归恢复", () => {
  const blocked={issueId:"issue-a",revision:3,version:"risk-1",blocked:true,features:[
    {id:"f",title:"中文导出",completed:true,pendingBugs:1,reviewId:"old",problems:["验收已过期"]},
  ]};
  function showClose(){
    const data=detail("close");
    const changed=vi.fn();
    api.queryLifecycleObject.mockResolvedValue(data);
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={changed}/>);
    return {data,changed};
  }
  it("关闭检查复用详情弹窗，返回和 Esc 恢复原位置且不提交", async () => {
    const user = userEvent.setup();
    api.checkRequirementClose.mockResolvedValue(blocked);
    showClose();
    const detail = screen.getByRole("dialog");
    const body = detail.querySelector(".ui-dialog-body")!;
    const trigger = screen.getByRole("button", { name: "关闭工作项" });
    body.scrollTop = 120;
    for (const escape of [false, true]) {
      await user.click(trigger);
      await screen.findByText("确认例外关闭");
      expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(screen.getByRole("dialog", { name: "关闭工作项" })).toBe(detail);
      expect(screen.queryByRole("button", { name: "关闭工作项" })).toBeNull();
      const back = screen.getByRole("button", { name: "返回详情" });
      await user.tab();
      expect(document.activeElement).toBe(back);
      if (escape) await user.keyboard("{Escape}");
      else await user.click(back);
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(body.scrollTop).toBe(120);
    }
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
  });
  it("提交关闭期间返回和 Esc 不会提前离开，回执到达后才恢复详情", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    api.writeLifecycleIssue.mockReturnValueOnce(new Promise<Issue>(resolve => {
      finish = () => resolve(issue());
    }));
    const { changed } = showClose();
    const detail = screen.getByRole("dialog");
    await user.click(screen.getByRole("button", { name: "关闭工作项" }));
    await user.type(await screen.findByLabelText("处置理由"), "回归通过");
    await user.click(screen.getByRole("button", { name: "确认" }));
    await user.click(screen.getByRole("button", { name: "返回详情" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "关闭工作项" })).toBe(detail);
    expect(changed).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(screen.getByRole("dialog")).toBe(detail);
    expect(screen.queryByRole("button", { name: "返回详情" })).toBeNull();
  });
  it("阻断状态须主动确认并填写单独的例外理由，重新核对时撤销确认",async()=>{
    const user=userEvent.setup();
    api.checkRequirementClose.mockResolvedValue(blocked);
    const {data,changed}=showClose();
    await user.click(screen.getByRole("button",{name:"关闭工作项"}));
    const panel=within(screen.getByRole("dialog",{name:"关闭工作项"}));
    const submit=await panel.findByText("确认例外关闭");
    expect(panel.getByText("验收已过期")).toBeTruthy();
    expect(panel.queryByText("处置理由")).toBeNull();
    await user.click(panel.getByRole("checkbox"));
    await user.type(panel.getByLabelText("例外理由"),"  ");
    expect(submit).toHaveProperty("disabled",true);
    await user.type(panel.getByLabelText("例外理由"),"另案跟进导出缺陷");
    await user.click(panel.getByText("重新核对关闭条件"));
    const check=await panel.findByRole("checkbox");
    expect(check).toHaveProperty("checked",false);
    expect(panel.getByText("确认例外关闭")).toHaveProperty("disabled",true);
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await user.click(check);
    await user.click(panel.getByText("确认例外关闭"));
    await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
    expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,3,{kind:"closeException",gateVersion:"risk-1",confirmed:true,reason:"另案跟进导出缺陷"});
  });
  it("检查失败不允许关闭或例外，重试回读最新修订与通过记录",async()=>{
    const user=userEvent.setup();
    api.checkRequirementClose.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce({
      ...blocked,revision:4,blocked:false,features:[{...blocked.features[0],pendingBugs:0,problems:[]}]});
    const {data}=showClose();
    api.queryLifecycleObject.mockResolvedValue({...data,item:{...data.item,nativeRevision:4}});
    await user.click(screen.getByRole("button",{name:"关闭工作项"}));
    const panel=within(screen.getByRole("dialog",{name:"关闭工作项"}));
    await panel.findByText("读取失败");
    expect(panel.queryByRole("checkbox")).toBeNull();
    expect(panel.getByText("确认")).toHaveProperty("disabled",true);
    await user.click(panel.getByText("重新核对关闭条件"));
    await panel.findByText("关闭检查已通过");
    await user.type(panel.getByLabelText("处置理由"),"已完成回归");
    await user.click(panel.getByText("确认"));
    expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,4,{kind:"close",reason:"已完成回归"});
  });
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
  it("重复候选读取失败可重试，翻页清空旧选择，按编号区分同名目标", async () => {
    const user=userEvent.setup(); const data=detail("duplicate");
    api.collabIssueList.mockRejectedValueOnce(new Error("暂时不可用"))
      .mockResolvedValueOnce({items:[issue("first")],total:101,page:1,pageSize:100})
      .mockResolvedValue({items:[issue("second")],total:101,page:2,pageSize:100});
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} />);
    await user.click(screen.getByRole("button",{name:"标记重复关系"}));
    await user.click(await screen.findByText("重试读取候选"));
    await user.type(screen.getByRole("textbox",{name:"处置理由"}),"重复提交");
    const select = screen.getByRole("combobox",{name:"重复指向的工作项"});
    await user.click(select);
    await user.click(await screen.findByRole("option",{name:/原始需求 · first/}));
    await user.click(screen.getByText("下一页候选"));
    await screen.findByText("候选第 2 页");
    expect(screen.getByText("标记重复")).toHaveProperty("disabled",true);
    expect(api.collabIssueList).toHaveBeenLastCalledWith("plan-a",expect.objectContaining({page:2}));
    await user.click(select);
    await user.click(await screen.findByRole("option",{name:/原始需求 · second/}));
    await user.click(screen.getByText("标记重复"));
    expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,3,expect.objectContaining({target:expect.objectContaining({id:"second"})}));
  });
  it.each(["VALIDATION_ERROR","CONFLICT"] as const)("复测遇到 %s 时重新核对当前 Bug 并排除失效证据",async code=>{
    const user=userEvent.setup(); const data=detail("verify");
    data.item.displayKind="bug";
    const bug={...issue(),kind:"bug",status:"resolved"};
    const old={id:"old",title:"旧回归"};
    api.collabIssueGet.mockResolvedValueOnce({issue:bug,evidence:[old]})
      .mockResolvedValue({issue:{...bug,revision:4},evidence:[old,{id:"new",title:"本次回归"}],supersededEvidenceIds:["old"]});
    api.writeLifecycleIssue.mockRejectedValueOnce(new AppError("证据已失效",{code}));
    api.queryLifecycleObject.mockResolvedValue({...data,item:{...data.item,nativeRevision:4}});
    render(<LifecycleObjectDetail detail={data} readOnly={false} onSelect={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button",{name:"人工验证"}));
    const select = screen.getByRole("combobox",{name:"回归证据"});
    await user.click(select);
    await user.click(await screen.findByRole("option",{name:"旧回归"}));
    await user.click(screen.getByRole("button",{name:"确认"}));
    await user.click(await screen.findByText("刷新 Bug 并重新选择回归证据"));
    expect(screen.getByRole("button",{name:"确认"})).toHaveProperty("disabled",true);
    await user.click(select);
    expect(screen.queryByRole("option",{name:"旧回归"})).toBeNull();
    await user.click(await screen.findByRole("option",{name:"本次回归"}));
    await user.click(screen.getByRole("button",{name:"确认"}));
    expect(api.writeLifecycleIssue).toHaveBeenLastCalledWith(data.item.ref,4,{kind:"verify",evidenceId:"new"});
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
    await user.click(await screen.findByRole("option",{name:"需求 · 原始需求 · original"}));
    await user.click(within(dialog).getByRole("button",{name:"标记重复"}));
    await waitFor(()=>expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref,3,{kind:"duplicate",reason:"同一原始问题的重复输入",
      target:{workspaceProjectId:"root-a",planningProjectId:"plan-a",kind:"issue",id:"original"},expectedTargetRevision:3}));
  });
});
