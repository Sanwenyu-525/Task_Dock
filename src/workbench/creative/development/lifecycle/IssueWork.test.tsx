// @vitest-environment jsdom
import {afterEach,it,expect,vi} from "vitest";
import {cleanup,render,fireEvent,screen,waitFor} from "@testing-library/react";
import {IssueWork} from "./IssueWork";
import {lifecycleItem} from "./lifecycleFixtures.testHelpers";

const api=vi.hoisted(()=>({invoke:vi.fn(),pick:vi.fn()}));
vi.mock("../../../../lib/errors",async original=>({...await original<typeof import("../../../../lib/errors")>(),invokeCommand:api.invoke}));
vi.mock("@tauri-apps/plugin-dialog",()=>({open:api.pick}));
afterEach(()=>{cleanup();vi.resetAllMocks();localStorage.clear();});
const progress={features:2,completedFeatures:1,tasks:4,completedTasks:3,bugs:1};
function mount(bug=false,readOnly=false,revision=3){
  api.invoke.mockImplementation(async (cmd,args)=>{
    if(cmd==="development_issue_work") return args.revision===null?{progress,versions:[2]}:
      {revision,version:{revision:2,before:{title:"原始需求"},after:{title:"第二版需求"}},current:{title:"当前需求"}};
    return {taskId:args.request.operation.kind==="fix"?"task":undefined,linkId:"l",revision:4,evidenceId:"e"};
  });
  const props={item:{...lifecycleItem(),displayKind:bug?"bug":"requirement",nativeStatus:{namespace:"issue",value:"open",label:"待处理"}},
    readOnly,onChanged:vi.fn(),onSelect:vi.fn()};
  render(<IssueWork {...props}/>);
  return props;
}
it("自动汇总、三方对比及明确恢复",async()=>{
  const props=mount();
  await screen.findByText(/关联功能完成 1\/2/);
  fireEvent.click(screen.getByText("对比历史正文"));
  await screen.findByText("修改前 · 原始需求");
  expect(screen.getByText("修改后 · 第二版需求")).toBeTruthy();
  expect(screen.getByText("当前 · 当前需求")).toBeTruthy();
  expect(props.onChanged).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认恢复到修订 2 前"));
  await waitFor(()=>expect(props.onChanged).toHaveBeenCalledOnce());
  expect(api.invoke.mock.calls.find(([cmd])=>cmd==="development_issue_execute")?.[1].request)
    .toMatchObject({expectedRevision:3,operation:{kind:"restore",revision:2}});
});
it("对比时检测到新修订阻止恢复",async()=>{
  mount(false,false,5);
  fireEvent.click(await screen.findByText("对比历史正文"));
  expect(await screen.findByText("确认恢复到修订 2 前")).toHaveProperty("disabled",true);
});
it("Bug 修复任务回执跳转及选择日志后回读",async()=>{
  const props=mount(true);
  fireEvent.click(screen.getByText("创建修复任务"));
  fireEvent.click(await screen.findByText("打开修复任务"));
  expect(props.onSelect).toHaveBeenCalledWith(expect.objectContaining({kind:"task",id:"task"}),expect.anything());
  api.pick.mockResolvedValue("C:/fixtures/bug.log");
  fireEvent.click(screen.getByText("添加截图、日志或附件"));
  await waitFor(()=>expect(props.onChanged).toHaveBeenCalledTimes(2));
  expect(api.invoke).toHaveBeenCalledWith("development_issue_execute",expect.objectContaining({
    request:expect.objectContaining({operation:{kind:"attach",path:"C:/fixtures/bug.log"}})}));
});
it("只读时仍可查看历史而不可恢复或新建",async()=>{
  mount(true,true);
  fireEvent.click(await screen.findByText("对比历史正文"));
  await screen.findByText("修改前 · 原始需求");
  expect(screen.queryByText(/确认恢复到/)).toBeNull();
  expect(screen.queryByText("创建修复任务")).toBeNull();
});
it("修复任务创建回执丢失后重启，手工重试原请求且不重复生成操作编号",async()=>{
  mount(true);
  await screen.findByText(/修复任务完成/);
  api.invoke.mockRejectedValueOnce(new Error("写入结果未知"));
  fireEvent.click(screen.getByText("创建修复任务"));
  await screen.findByText("写入结果未知");
  const first=api.invoke.mock.calls.find(([cmd])=>cmd==="development_issue_execute");
  cleanup();
  mount(true);
  expect(screen.queryByText("创建修复任务")).toBeNull();
  expect(api.invoke.mock.calls.filter(([cmd])=>cmd==="development_issue_execute")).toHaveLength(1);
  fireEvent.click(screen.getByText("核对并重试原修复任务"));
  await screen.findByText("打开修复任务");
  expect(api.invoke.mock.calls.filter(([cmd])=>cmd==="development_issue_execute")[1]).toEqual(first);
  expect(localStorage.length).toBe(0);
});
