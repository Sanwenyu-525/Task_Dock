// @vitest-environment jsdom
import { afterEach,expect,it,vi } from "vitest";
import { cleanup,render,screen,fireEvent,waitFor } from "@testing-library/react";
import { IssuePool } from "./IssuePool";
import { IssueHistory } from "./IssueHistory";

const invoke = vi.hoisted(()=>vi.fn());
vi.mock("../../../../lib/errors",async original=>({...await original<typeof import("../../../../lib/errors")>(),invokeCommand:invoke}));
afterEach(()=>{cleanup();vi.resetAllMocks();localStorage.clear();});
const row = {id:"b",planId:"p",planTitle:"当前计划",title:"导出失败",kind:"bug",status:"resolved",priority:"P1",assignee:"",
  revision:3,updatedAt:"2026-12-20",tracking:{tags:[],deadline:null,severity:null,frequency:null}};
const page={rows:[row],total:1,readOnly:false};
function show(){
  const props={root:"a",planScope:"current",readOnly:false,open:vi.fn(),reload:vi.fn()};
  render(<IssuePool {...props}/>);
  fireEvent.click(screen.getByText("需求池与 Bug"));
  return props;
}
const change=(name:string,value:string)=>fireEvent.change(screen.getByLabelText(name),{target:{value}});
it("同编号跨项目、跨计划不串稿，回到原计划自动合并跟进草稿并保留尚未决断的字段", async()=>{
  const props={root:"a",planScope:"current",readOnly:false,open:vi.fn(),reload:vi.fn()};
  invoke.mockResolvedValue(page);
  const view=render(<IssuePool {...props}/>);
  async function edit(){
    fireEvent.click(screen.getByRole("button",{name:"需求池与 Bug"}));
    fireEvent.click(await screen.findByText("编辑跟进"));
  }
  await edit();
  change("负责人","我");change("标签","草稿一，草稿二，");change("严重程度","major");
  view.rerender(<IssuePool {...props} root="b"/>);
  await edit();
  expect(screen.getByLabelText("负责人")).toHaveProperty("value","");
  invoke.mockResolvedValue({...page,rows:[{...row,planId:"other"}]});
  view.rerender(<IssuePool {...props} planningProjectId="other"/>);
  await edit();
  expect(screen.getByLabelText("标签")).toHaveProperty("value","");
  invoke.mockResolvedValue({...page,rows:[{...row,revision:4,priority:"P0",assignee:"同事"}]});
  view.rerender(<IssuePool {...props}/>);
  await edit();
  expect(screen.getByLabelText("标签")).toHaveProperty("value","草稿一，草稿二，");
  expect(screen.getByLabelText("严重程度")).toHaveProperty("value","major");
  expect(screen.getByLabelText("优先级")).toHaveProperty("value","P0");
  expect(screen.getByText("保存跟进")).toHaveProperty("disabled",true);
  view.unmount();
  render(<IssuePool {...props}/>);
  await edit();
  fireEvent.click(screen.getByText("采用最新负责人"));
  expect(screen.getByLabelText("负责人")).toHaveProperty("value","同事");
  expect(invoke.mock.calls.every(([cmd])=>cmd==="development_issue_pool")).toBe(true);
});
it("批量草稿恢复前核对每条修订，成员变化时不得静默缩小批次", async()=>{
  const second={...row,id:"c",title:"另一条"};
  invoke.mockResolvedValue({...page,total:2,rows:[row,second]});
  show();
  fireEvent.click(await screen.findByLabelText("全选本页"));
  fireEvent.click(screen.getByText("批量调整（2）"));
  change("统一负责人","小林");
  cleanup();
  show();
  fireEvent.click(await screen.findByText("恢复批量草稿（2）"));
  await screen.findByText("确认批量调整");
  expect(screen.getByLabelText("统一负责人")).toHaveProperty("value","小林");
  cleanup();
  invoke.mockResolvedValue(page);
  show();
  await screen.findByText(row.title);
  fireEvent.click(screen.getByText("恢复批量草稿（2）"));
  await screen.findByText(/无法核对原批次/);
  expect(screen.queryByText("确认批量调整")).toBeNull();
  fireEvent.click(screen.getByLabelText("全选本页"));
  fireEvent.click(screen.getByText("批量调整（1）"));
  expect(screen.getByText("确认批量调整")).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByText("对本次选择沿用输入"));
  expect(screen.getByText("确认批量调整")).toHaveProperty("disabled",false);
  expect(invoke.mock.calls.every(([cmd])=>cmd==="development_issue_pool")).toBe(true);
});
it.each([true,false])("无回执后重启，完全相同的跟进请求复用原编号，批量=%s",async batch=>{
  const make = batch ? "development_pool_batch" : "development_issue_pool_save";
  invoke.mockImplementation(async cmd=>{if(cmd===make)throw new Error("超时");return page;});
  const start=async(restart:boolean)=>{
    show();
    await screen.findByText(row.title);
    if(batch){
      if(restart) fireEvent.click(screen.getByText("恢复批量草稿（1）"));
      else{
        fireEvent.click(screen.getByLabelText("全选本页"));
        fireEvent.click(screen.getByText("批量调整（1）"));
      }
    }else fireEvent.click(screen.getByText("编辑跟进"));
    const field=batch?"统一负责人":"负责人";
    await screen.findByLabelText(field);
    if(!restart) change(field,"小林");
    expect(screen.getByLabelText(field)).toHaveProperty("value","小林");
    expect(invoke.mock.calls.filter(([cmd])=>cmd===make)).toHaveLength(restart?1:0);
    fireEvent.click(screen.getByText(batch?"确认批量调整":"保存跟进"));
    await screen.findByText(/超时/);
  };
  await start(false);cleanup();await start(true);
  const writes=invoke.mock.calls.filter(([cmd])=>cmd===make);
  expect(writes[1]).toEqual(writes[0]);
});
it("个人队列精确指定负责人，切换待办和待修复时清理互斥条件",async()=>{
  invoke.mockResolvedValue(page);
  show();
  change("我的负责人名称","小李");
  for(const [label,queue,kind] of [["我的待办","todo","requirement"],["待我修复","fix","bug"],["待我验证","verify","bug"]]){
    fireEvent.click(screen.getByText(label));
    await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith("development_issue_pool",expect.objectContaining({
      filter:expect.objectContaining({owner:"小李",queue,kind,page:0})})));
  }
  fireEvent.click(screen.getByText("取消负责人限制"));
  await waitFor(()=>expect(invoke.mock.calls.at(-1)?.[1].filter.owner).toBeUndefined());
  localStorage.removeItem("development.pool.owner.a");
});
it("查看逾期时清除原选择，批量调整必须核对确认，回读后无选中项",async()=>{
  invoke.mockResolvedValueOnce({...page,overdueCount:2}).mockResolvedValueOnce({
    ...page,rows:[row,{...row,id:"c",title:"另一个问题"}],total:2,overdueCount:2
  }).mockResolvedValueOnce(["b","c"]).mockResolvedValue(page);
  const props=show();
  fireEvent.click(await screen.findByLabelText("全选本页"));
  fireEvent.click(screen.getByText("查看逾期"));
  await screen.findByText("另一个问题");
  expect(screen.getByText("批量调整（0）")).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByLabelText("全选本页"));
  fireEvent.click(screen.getByText("批量调整（2）"));
  expect(screen.getByText("确认批量调整")).toHaveProperty("disabled",true);
  change("统一负责人","小李");
  expect(invoke).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("确认批量调整"));
  await screen.findByText(/已批量更新/);
  expect(invoke).toHaveBeenCalledWith("development_pool_batch",{workspaceProjectId:"a",request:{
    operationId:expect.any(String),assignee:"小李",priority:undefined,targets:[
      {id:"b",planId:"p",revision:3},{id:"c",planId:"p",revision:3}
    ]}});
  expect(props.reload).toHaveBeenCalledOnce();
  expect(await screen.findByText("批量调整（0）")).toBeTruthy();
});
it("按需加载时间线，查看同计划相似 Bug 不提交写入",async()=>{
  const onSelect=vi.fn();
  invoke.mockResolvedValue({events:[{at:"2026-12-01T00:00:00Z",action:"update",actor:"小李",
    revision:2,reason:"修订复现条件",fields:["environment"]}],similar:[{id:"b2",title:"导出异常",status:"open",reason:"标题相似"}],truncated:true});
  render(<IssueHistory target={{workspaceProjectId:"a",planningProjectId:"p",kind:"issue",id:"b"}} bug revision={2} onSelect={onSelect}/>);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("处理时间线与相似 Bug"));
  expect(await screen.findByText("修订复现条件")).toBeTruthy();
  expect(screen.getByText("环境")).toBeTruthy();
  fireEvent.click(screen.getByText(/导出异常/));
  expect(onSelect).toHaveBeenCalledWith({workspaceProjectId:"a",planningProjectId:"p",kind:"issue",id:"b2"},expect.anything());
  expect(invoke).toHaveBeenCalledTimes(1);
});
it("按待验证队列跟进 Bug，复核写入范围和回读后的标签、期限与分派",async()=>{
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce(page).mockResolvedValueOnce({issueId:"b",revision:4,
    tracking:{tags:["导出"],deadline:"2025-01-02",severity:"major",frequency:"often"}})
    .mockResolvedValue({...page,rows:[{...row,assignee:"小李",overdue:true,tracking:{tags:["导出"],deadline:"2025-01-02",severity:"major",frequency:"often"}}]});
  const props=show();
  await screen.findByText("导出失败");
  change("跟进队列","verify");
  fireEvent.click(await screen.findByText("编辑跟进"));
  expect(invoke).toHaveBeenLastCalledWith("development_issue_pool",expect.objectContaining({filter:expect.objectContaining({queue:"verify",kind:"bug",planScope:"current"})}));
  change("负责人","小李");change("严重程度","major");change("复现频率","often");change("修复期限","2025-01-02");change("标签","导出， 导出");
  fireEvent.click(screen.getByText("保存跟进"));
  await screen.findByText(/已逾期/, { selector: "strong" });
  expect(screen.getByText(/截止 2025-01-02/).textContent).toContain("#导出");
  expect(invoke).toHaveBeenCalledWith("development_issue_pool_save",{workspaceProjectId:"a",change:{
    operationId:expect.any(String),planId:"p",issueId:"b",expectedRevision:3,priority:"P1",assignee:"小李",
    tracking:{deadline:"2025-01-02",severity:"major",frequency:"often",tags:["导出"]}}});
  expect(props.reload).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button",{name:"导出失败"}));
  expect(props.open).toHaveBeenCalledWith({kind:"issue",id:"b",workspaceProjectId:"a",planningProjectId:"p"},expect.anything());
});
it("并行改派后按字段合并，拒绝错误计划和不匹配回执，原样重试沿用操作编号",async()=>{
  const latest = {...row,revision:4,priority:"P0",assignee:"小陈",tracking:{...row.tracking,tags:["并行"],severity:"major"}};
  const tracking = {...latest.tracking,tags:["本地"]};
  invoke.mockResolvedValueOnce(page)
    .mockRejectedValueOnce({code:"CONFLICT",message:"修订冲突"})
    .mockResolvedValueOnce({...page,rows:[{...latest,planId:"other"}]})
    .mockResolvedValueOnce({...page,rows:[latest]})
    .mockResolvedValueOnce({issueId:"b",revision:5,tracking:latest.tracking})
    .mockResolvedValueOnce({issueId:"b",revision:5,tracking})
    .mockResolvedValue({...page,rows:[{...latest,tracking,revision:5}]});
  const props=show();
  fireEvent.click(await screen.findByText("编辑跟进"));
  change("负责人","小李"); change("标签","本地");
  fireEvent.click(screen.getByText("保存跟进"));
  fireEvent.click(await screen.findByText("读取最新跟进信息并保留输入"));
  await screen.findByText(/无法核实更新后的可写工作项/);
  expect(screen.getByText("保存跟进")).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByText("读取最新跟进信息并保留输入"));
  fireEvent.click(await screen.findByText("采用最新负责人"));
  expect(screen.getByText("保存跟进")).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByText("保留我的标签"));
  expect(screen.getByLabelText("严重程度")).toHaveProperty("value","major");
  fireEvent.click(screen.getByText("保存跟进"));
  await screen.findByText(/工作项回执不一致/);
  expect(props.reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存跟进"));
  await screen.findByText(/已保存/);
  expect(invoke.mock.calls[4][1].change).toMatchObject({expectedRevision:4,assignee:"小陈",priority:"P0",tracking});
  expect(invoke.mock.calls[5]).toEqual(invoke.mock.calls[4]);
  expect(props.reload).toHaveBeenCalledOnce();
});
it("批量冲突不能反复提交旧版本，刷新清空选择", async () => {
  invoke.mockResolvedValueOnce(page).mockRejectedValueOnce({code:"CONFLICT",message:"整批未保存"}).mockResolvedValue(page);
  const props=show();
  fireEvent.click(await screen.findByLabelText("全选本页"));
  fireEvent.click(screen.getByText("批量调整（1）"));
  change("统一负责人","小周");
  fireEvent.click(screen.getByText("确认批量调整"));
  await screen.findByText("刷新并重新选择");
  expect(screen.getByText("确认批量调整")).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByText("刷新并重新选择"));
  await screen.findByText("批量调整（0）");
  expect(props.reload).not.toHaveBeenCalled();
});
it("需求不显示 Bug 专属项，保存冲突保留输入",async()=>{
  invoke.mockResolvedValueOnce({...page,rows:[{...row,kind:"feature"}]}).mockRejectedValueOnce(new Error("版本冲突"));
  show();
  fireEvent.click(await screen.findByText("编辑跟进"));
  expect(screen.queryByLabelText("复现频率")).toBeNull();
  change("标签","工作台");fireEvent.click(screen.getByText("保存跟进"));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent",expect.stringContaining("版本冲突"));
  expect(screen.getByLabelText("标签")).toHaveProperty("value","工作台");
});
it("只读项目可以翻页搜索，改变条件后回到第一页",async()=>{
  invoke.mockResolvedValue({...page,total:42,readOnly:true});
  show();
  await screen.findByText("导出失败");
  expect(screen.queryByText("编辑跟进")).toBeNull();
  fireEvent.click(screen.getByText("下一页"));
  await screen.findByText(/第 2 页/);
  change("搜索需求池","小周");fireEvent.click(screen.getByText("搜索"));
  await waitFor(()=>expect(invoke).toHaveBeenLastCalledWith("development_issue_pool",expect.objectContaining({
    filter:expect.objectContaining({page:0,query:"小周"})})));
});

it("最后一页的记录移出筛选范围后返回有效页，提示变化并聚焦搜索框", async () => {
  invoke.mockResolvedValue({ ...page, total: 41 });
  const props = { root: "a", readOnly: false, open: vi.fn(), reload: vi.fn() };
  const view = render(<IssuePool {...props} />);
  fireEvent.click(screen.getByText("需求池与 Bug"));
  fireEvent.click(await screen.findByText("下一页"));
  await screen.findByText(/第 2 页/);
  fireEvent.click(screen.getByRole("button", { name: row.title }));
  view.rerender(<IssuePool {...props} inspecting />);
  invoke.mockResolvedValueOnce({ ...page, rows: [], total: 40 })
    .mockResolvedValue({ ...page, rows: [{ ...row, id: "new", title: "队列剩余记录" }], total: 40 });
  view.rerender(<IssuePool {...props} />);
  await screen.findByText("队列剩余记录");
  expect(screen.getByText(/第 1 页/)).toBeTruthy();
  await screen.findByText(/原工作项已不在当前页/);
  expect(document.activeElement).toBe(screen.getByLabelText("搜索需求池"));
});

it("空队列不提示无效翻页，重置后能回到工作项", async () => {
  invoke.mockResolvedValueOnce({ ...page, rows: [], total: 0 }).mockResolvedValue(page);
  show();
  await screen.findByText(/没有匹配的未关闭工作项/);
  expect(screen.queryByRole("button", { name: "上一页" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重置" }));
  await screen.findByRole("button", { name: row.title });
});
