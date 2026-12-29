// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {NovelCreativeRulesPanel} from "./NovelCreativeRulesPanel";
import {creativeInvoke} from "../ipc";
import {copyText} from "../../../lib/clipboard";
import {activeModuleGuard,registerModuleGuard} from "../../../lib/moduleGuard";
import {useAgentOperationsStore} from "../../../store/useAgentOperationsStore";
import type {AgentOperation} from "../../../lib/bridge";
import type {CreativeRule,CreativeRulesSnapshot} from "./creativeRulesIpc";
vi.mock("../../../hooks/useMainUiVisible",()=>({useFullViewVisible:()=>true}));
vi.mock("../ipc",()=>({creativeInvoke:vi.fn()}));vi.mock("../../../lib/clipboard",()=>({copyText:vi.fn()}));
const invoke=vi.mocked(creativeInvoke),copy=vi.mocked(copyText);
const projectId="synthetic-novel",token="a".repeat(64);
const a:CreativeRule={id:"00000000-0000-4000-8000-000000000001",category:"authority",title:"正文优先",body:"以作者确认正文为准。",enabled:true,sortOrder:0,source:"author"};
const b:CreativeRule={id:"00000000-0000-4000-8000-000000000002",category:"forbidden",title:"不自动改稿",body:"等待作者确认。",enabled:true,sortOrder:1,source:"author"};
const empty:CreativeRulesSnapshot={projectId,schemaVersion:1,revision:0,versionToken:token,updatedAt:null,rules:[],effectiveMarkdown:""};
const existing:CreativeRulesSnapshot={...empty,revision:2,rules:[a,b],effectiveMarkdown:"# 创作规范\n\n正文优先\n"};
const props=()=>({projectId,archived:false,blocked:false,onNotice:vi.fn(),onEditingChange:vi.fn()});
afterEach(()=>{cleanup();useAgentOperationsStore.setState({recent:[]});vi.resetAllMocks();vi.unstubAllGlobals();});
async function open(){fireEvent.click(screen.getByRole("button",{name:/创作规范/}));await screen.findByRole("button",{name:"编辑规范"});}
describe("故事企划内的项目创作规范",()=>{
  it("lazy empty read never creates defaults or writes; explicit author save uses exact revision/token",async()=>{
    vi.stubGlobal("crypto",webcrypto);invoke.mockResolvedValueOnce(empty);render(<NovelCreativeRulesPanel {...props()}/>);expect(invoke).not.toHaveBeenCalled();await open();expect(screen.getByText("尚未设置创作规范。")).toBeTruthy();expect(invoke).toHaveBeenCalledWith("novel_creative_rules_get",{projectId});
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.click(screen.getByRole("button",{name:"新增规则"}));fireEvent.click(screen.getByRole("button",{name:"保存规范"}));expect((await screen.findByRole("alert")).textContent).toContain("标题和内容");expect(invoke).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"作者约束"}});fireEvent.change(screen.getByRole("textbox",{name:"规范内容"}),{target:{value:"保留原稿"}});
    invoke.mockImplementationOnce(async(_cmd,args)=>{const request=(args?.input as {rules:CreativeRule[]});return {...empty,revision:1,versionToken:"b".repeat(64),rules:request.rules.map(rule=>({...rule,source:"author"})),effectiveMarkdown:"原稿规则"} as never;});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
    expect(invoke.mock.calls[1][0]).toBe("novel_creative_rules_save");const request=invoke.mock.calls[1][1]?.input as {projectId:string;expectedRevision:number;expectedVersionToken:string;rules:Array<Record<string,unknown>>};expect(request).toMatchObject({projectId,expectedRevision:0,expectedVersionToken:token,rules:[{category:"authority",title:"作者约束",body:"保留原稿",enabled:true,sortOrder:0}]});expect(request.rules[0].source).toBeUndefined();expect(request.rules[0].id).toMatch(/^[a-f0-9-]{36}$/);
  });
  it("exact ordered enabled edits preserve IDs and restore the underlying module guard",async()=>{
    invoke.mockResolvedValueOnce(existing);const prior={id:"brief-test",label:()=>"企划",isDirty:()=>false,discard:vi.fn()};const unregister=registerModuleGuard(prior);
    try{render(<NovelCreativeRulesPanel {...props()}/>);await open();expect(activeModuleGuard()?.id).toBe(prior.id);fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));expect(activeModuleGuard()?.id).toBe(`novel-creative-rules:${projectId}`);
      fireEvent.click(screen.getByRole("button",{name:"规则下移"}));fireEvent.click(screen.getByRole("switch",{name:"启用"}));expect(activeModuleGuard()?.isDirty()).toBe(true);
      invoke.mockImplementationOnce(async(_cmd,args)=>({...existing,revision:3,versionToken:"c".repeat(64),rules:(args?.input as {rules:CreativeRule[]}).rules.map(rule=>({...rule,source:"author"})),effectiveMarkdown:"author saved"} as never));fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
      expect(invoke.mock.calls[1][1]).toMatchObject({input:{expectedRevision:2,expectedVersionToken:token,rules:[{id:b.id,sortOrder:0,enabled:true},{id:a.id,sortOrder:1,enabled:false}]}});expect(activeModuleGuard()?.id).toBe(prior.id);
    }finally{cleanup();unregister();}
  });
  it("uncertain save preserves draft and only explicit readback checks current content, never repeats write",async()=>{
    invoke.mockResolvedValueOnce(existing);render(<NovelCreativeRulesPanel {...props()}/>);await open();fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"新标题"}});invoke.mockRejectedValueOnce(Error("回复丢失"));fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"核对保存结果"});
    expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","新标题");expect((screen.getByRole("button",{name:"保存规范"}) as HTMLButtonElement).disabled).toBe(true);
    invoke.mockResolvedValueOnce({...existing,revision:3,versionToken:"b".repeat(64),rules:[{...a,title:"新标题"},b]});fireEvent.click(screen.getByRole("button",{name:"核对保存结果"}));await screen.findByRole("button",{name:"编辑规范"});expect(invoke.mock.calls.map(x=>x[0])).toEqual(["novel_creative_rules_get","novel_creative_rules_save","novel_creative_rules_get"]);
  });
  it("archived only reads and copies backend canonical Markdown; no writes",async()=>{
    const latest={...existing,revision:3,versionToken:"b".repeat(64),effectiveMarkdown:"后台确认的最新 Markdown"};
    invoke.mockResolvedValueOnce(existing).mockResolvedValueOnce(latest);copy.mockResolvedValue(true);render(<NovelCreativeRulesPanel {...props()} archived/>);await open();expect((screen.getByRole("button",{name:"编辑规范"}) as HTMLButtonElement).disabled).toBe(true);fireEvent.click(screen.getByRole("button",{name:"复制 Markdown"}));await waitFor(()=>expect(copy).toHaveBeenCalledWith(latest.effectiveMarkdown));expect(invoke.mock.calls.map(call=>call[0])).toEqual(["novel_creative_rules_get","novel_creative_rules_get"]);
  });
  it("sparse CLI order values and provenance are preserved when appending an author rule",async()=>{
    vi.stubGlobal("crypto",webcrypto);
    const mixed={...existing,rules:[{...a,sortOrder:10,source:"cli" as const},{...b,sortOrder:30,source:"agent" as const}]};
    invoke.mockResolvedValueOnce(mixed);render(<NovelCreativeRulesPanel {...props()}/>);await open();
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.click(screen.getByRole("button",{name:"新增规则"}));
    fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"新增作者规则"}});
    fireEvent.change(screen.getByRole("textbox",{name:"规范内容"}),{target:{value:"原稿约束"}});
    invoke.mockImplementationOnce(async(_cmd,args)=>({...mixed,revision:3,versionToken:"b".repeat(64),
      rules:(args?.input as {rules:CreativeRule[]}).rules.map(rule=>({...rule,source:rule.id===a.id?"cli":rule.id===b.id?"agent":"author"}))} as never));
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
    const rules=(invoke.mock.calls[1][1]?.input as {rules:CreativeRule[]}).rules;
    expect(rules.map(rule=>rule.sortOrder)).toEqual([10,30,31]);expect(rules[0].id).toBe(a.id);expect(rules[1].id).toBe(b.id);
    expect(screen.getByText(/来源：CLI/)).toBeTruthy();expect(screen.getByText(/来源：Agent/)).toBeTruthy();
  });
  it("an unchanged exact base after unknown save lets the author retain and explicitly retry the original draft",async()=>{
    invoke.mockResolvedValueOnce(existing).mockRejectedValueOnce(Error("回复未知")).mockResolvedValueOnce(existing);
    render(<NovelCreativeRulesPanel {...props()}/>);await open();
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"保留草稿"}});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"核对保存结果"});
    fireEvent.click(screen.getByRole("button",{name:"核对保存结果"}));await screen.findByText("原版本未变化，草稿已保留，可再次保存。");
    expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","保留草稿");
    expect((screen.getByRole("button",{name:"保存规范"}) as HTMLButtonElement).disabled).toBe(false);
    expect(invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save")).toHaveLength(1);
    invoke.mockResolvedValueOnce({...existing,revision:3,versionToken:"b".repeat(64),rules:[{...a,title:"保留草稿"},b]});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
    const saves=invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save");expect(saves).toHaveLength(2);expect(saves[0]).toEqual(saves[1]);
  });
  it("an explicit conflict check rebases independent CLI edits without overwriting either side or auto-saving",async()=>{
    const latest={...existing,revision:3,versionToken:"b".repeat(64),rules:[a,{...b,body:"CLI 补充约束",source:"cli" as const}]};
    invoke.mockResolvedValueOnce(existing).mockRejectedValueOnce({code:"CONFLICT",message:"规范已更新"}).mockResolvedValueOnce(latest);
    render(<NovelCreativeRulesPanel {...props()}/>);await open();
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));
    fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"本地新标题"}});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"核对保存结果"});
    fireEvent.click(screen.getByRole("button",{name:"核对保存结果"}));
    fireEvent.click(await screen.findByRole("button",{name:"合并不冲突的草稿"}));
    expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","本地新标题");
    expect(invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save")).toHaveLength(1);
    invoke.mockResolvedValueOnce({...latest,revision:4,versionToken:"c".repeat(64),rules:[{...a,title:"本地新标题"},latest.rules[1]]});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
    const request=invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save").at(-1)?.[1];
    expect(request).toMatchObject({input:{expectedRevision:3,expectedVersionToken:latest.versionToken,rules:[{id:a.id,title:"本地新标题"},{id:b.id,body:"CLI 补充约束"}]}});
    expect(screen.getByText(/来源：CLI/)).toBeTruthy();
  });
  it("same-rule conflict keeps draft and permits copying it without applying newer rules",async()=>{
    const latest={...existing,revision:3,versionToken:"b".repeat(64),rules:[{...a,title:"远端标题",source:"cli" as const},b]};
    invoke.mockResolvedValueOnce(existing).mockRejectedValueOnce({code:"CONFLICT",message:"规范已更新"}).mockResolvedValueOnce(latest);
    copy.mockResolvedValue(true);render(<NovelCreativeRulesPanel {...props()}/>);await open();
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"本地标题"}});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"核对保存结果"});
    fireEvent.click(screen.getByRole("button",{name:"核对保存结果"}));await screen.findByText("冲突：本地标题");
    expect(screen.queryByRole("button",{name:"合并不冲突的草稿"})).toBeNull();
    expect((screen.getByRole("button",{name:"保存规范"}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","本地标题");
    fireEvent.click(screen.getByRole("button",{name:"复制未保存草稿"}));await waitFor(()=>expect(copy).toHaveBeenCalledTimes(1));
    expect(JSON.parse(copy.mock.calls[0][0])).toMatchObject({expectedRevision:2,rules:[{id:a.id,title:"本地标题"},{id:b.id}]});
    expect(invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save")).toHaveLength(1);
  });
  it("a failed rule refresh does not expose stale Markdown as current or authorize editing",async()=>{
    invoke.mockResolvedValueOnce(existing).mockRejectedValueOnce(Error("读取暂时失败"));
    render(<NovelCreativeRulesPanel {...props()}/>);await open();fireEvent.click(screen.getByRole("button",{name:"刷新"}));
    await screen.findByText(/刷新失败，仍显示上次规范/);
    expect((screen.getByRole("button",{name:"编辑规范"}) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button",{name:"复制 Markdown"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"复制 Markdown"}));expect(copy).not.toHaveBeenCalled();
    expect(screen.getByText(/正文优先/)).toBeTruthy();
    invoke.mockResolvedValueOnce(existing);fireEvent.click(screen.getByRole("button",{name:"刷新"}));
    await waitFor(()=>expect((screen.getByRole("button",{name:"编辑规范"}) as HTMLButtonElement).disabled).toBe(false));
  });
  it("late old-project readback cannot appear in newly selected project",async()=>{
    let finish!:(value:CreativeRulesSnapshot)=>void;invoke.mockImplementationOnce(()=>new Promise(resolve=>finish=(value)=>resolve(value as never)));const p=props(),view=render(<NovelCreativeRulesPanel {...p}/>);fireEvent.click(screen.getByRole("button",{name:/创作规范/}));view.rerender(<NovelCreativeRulesPanel {...p} projectId="synthetic-other"/>);await act(async()=>finish(existing));expect(screen.queryByText("正文优先")).toBeNull();expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("CLI and registered Agent sources are truthful, and author save does not send source fields",async()=>{
    const mixed={...existing,rules:[{...a,source:"cli" as const},{...b,source:"agent" as const}]};
    invoke.mockResolvedValueOnce(mixed);render(<NovelCreativeRulesPanel {...props()}/>);await open();
    expect(screen.getByText(/来源：CLI/)).toBeTruthy();expect(screen.getByText(/来源：Agent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));expect(screen.getByText("已保存来源：CLI")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"作者更新"}});
    invoke.mockResolvedValueOnce({...mixed,revision:3,versionToken:"b".repeat(64),rules:[{...a,title:"作者更新",source:"author"},mixed.rules[1]]});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
    const rules=(invoke.mock.calls[1][1]?.input as {rules:Array<Record<string,unknown>>}).rules;
    expect(rules.every(rule=>!("source" in rule))).toBe(true);expect(screen.getByText(/来源：作者/)).toBeTruthy();expect(screen.getByText(/来源：Agent/)).toBeTruthy();
  });
  it("committed current-project CLI operation refreshes clean view, preserves a dirty editor and visibly blocks stale save; cancel refreshes once",async()=>{
    invoke.mockResolvedValueOnce(existing);const updated={...existing,revision:3,versionToken:"b".repeat(64),rules:[{...a,title:"外部规则",source:"cli" as const},b]};
    render(<NovelCreativeRulesPanel {...props()}/>);await open();
    const publish=(id:string,project=projectId,status="committed")=>act(()=>useAgentOperationsStore.setState({recent:[{id,projectId:project,resourceKind:"novel.creative_rules",status} as AgentOperation]}));
    publish("foreign","synthetic-other");await act(async()=>{await new Promise(resolve=>setTimeout(resolve,300));});expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValueOnce(updated);publish("current");await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(2));await screen.findByText(/外部规则/);
    fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"本地未保存"}});
    publish("foreign-during-draft","synthetic-other");await act(async()=>{await new Promise(resolve=>setTimeout(resolve,300));});
    expect(invoke).toHaveBeenCalledTimes(2);expect(screen.getByRole("button",{name:"保存规范"})).toHaveProperty("disabled",false);
    publish("new-current");await screen.findByText(/创作规范已有外部更新，草稿已保留/);
    expect(invoke).toHaveBeenCalledTimes(2);expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","本地未保存");
    expect(screen.getByRole("button",{name:"保存规范"})).toHaveProperty("disabled",true);
    expect(screen.getByRole("button",{name:"规则下移"})).toHaveProperty("disabled",true);
    expect(screen.getByRole("switch",{name:"启用"})).toHaveProperty("disabled",true);
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));expect(invoke).toHaveBeenCalledTimes(2);
    invoke.mockResolvedValueOnce({...updated,revision:4,versionToken:"c".repeat(64),rules:[{...a,title:"外部新版",source:"agent"},b]});
    fireEvent.click(screen.getByRole("button",{name:"取消"}));await screen.findByText(/外部新版/);expect(invoke).toHaveBeenCalledTimes(3);expect(invoke.mock.calls.every(call=>call[0]==="novel_creative_rules_get")).toBe(true);
  });
});

function publishRuleCommit(id:string){
  act(()=>useAgentOperationsStore.setState({recent:[{id,projectId,resourceKind:"novel.creative_rules",status:"committed"} as AgentOperation]}));
}

it("无修改编辑器自动刷新 CLI 启停和顺序，按稳定 ID 保留作者选中项，不保存",async()=>{
  const latest={...existing,revision:3,versionToken:"b".repeat(64),rules:[
    {...b,sortOrder:0,enabled:false,source:"cli" as const},{...a,sortOrder:1,source:"cli" as const}]};
  invoke.mockResolvedValueOnce(existing).mockResolvedValueOnce(latest);
  render(<NovelCreativeRulesPanel {...props()}/>);await open();
  fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));
  fireEvent.click(screen.getByRole("combobox",{name:"选择规则"}));
  fireEvent.click(await screen.findByRole("option",{name:/不自动改稿/}));
  expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value",b.title);
  publishRuleCommit("cli-reordered");
  await waitFor(()=>expect(screen.getByRole("switch",{name:"启用"})).toHaveProperty("checked",false));
  expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value",b.title);
  expect(screen.getByRole("combobox",{name:"选择规则"}).textContent).toContain("1. 不自动改稿");
  expect(screen.getByRole("button",{name:"规则上移"})).toHaveProperty("disabled",true);
  expect(screen.getByRole("button",{name:"保存规范"})).toHaveProperty("disabled",true);
  expect(invoke.mock.calls.map(call=>call[0])).toEqual(["novel_creative_rules_get","novel_creative_rules_get"]);
});

it("事件防抖前点击保存先核对真实新版本，不提交旧版本，合并草稿后才显式保存",async()=>{
  const latest={...existing,revision:3,versionToken:"b".repeat(64),rules:[a,{...b,body:"CLI 补充约束",source:"cli" as const}]};
  invoke.mockResolvedValueOnce(existing).mockResolvedValueOnce(latest);
  render(<NovelCreativeRulesPanel {...props()}/>);await open();
  fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));
  fireEvent.change(screen.getByRole("textbox",{name:"标题"}),{target:{value:"作者保留标题"}});
  act(()=>{
    useAgentOperationsStore.setState({recent:[{id:"before-save",projectId,resourceKind:"novel.creative_rules",status:"committed"} as AgentOperation]});
    fireEvent.click(screen.getByRole("button",{name:"保存规范"}));
  });
  const merge=await screen.findByRole("button",{name:"合并不冲突的草稿"});
  expect(invoke.mock.calls.map(call=>call[0])).toEqual(["novel_creative_rules_get","novel_creative_rules_get"]);
  expect(screen.getByRole("textbox",{name:"标题"})).toHaveProperty("value","作者保留标题");
  fireEvent.click(merge);
  expect(invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save")).toHaveLength(0);
  invoke.mockResolvedValueOnce({...latest,revision:4,versionToken:"c".repeat(64),rules:[{...a,title:"作者保留标题"},latest.rules[1]]});
  fireEvent.click(screen.getByRole("button",{name:"保存规范"}));await screen.findByRole("button",{name:"编辑规范"});
  const request=invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save");
  expect(request).toHaveLength(1);expect(request[0][1]).toMatchObject({input:{expectedRevision:3,expectedVersionToken:latest.versionToken,rules:[{id:a.id,title:"作者保留标题"},{id:b.id,body:"CLI 补充约束"}]}});
  expect(screen.getByText(/来源：CLI/)).toBeTruthy();
});

it("编辑中发现同一条规则CLI冲突时保留原版本和草稿，提供核对/复制而非自动选边",async()=>{
  const latest={...existing,revision:3,versionToken:"b".repeat(64),rules:[{...a,body:"CLI改同一条",source:"cli" as const},b]};
  invoke.mockResolvedValueOnce(existing).mockResolvedValueOnce(latest);copy.mockResolvedValue(true);
  render(<NovelCreativeRulesPanel {...props()}/>);await open();
  fireEvent.click(screen.getByRole("button",{name:"编辑规范"}));
  fireEvent.change(screen.getByRole("textbox",{name:"规范内容"}),{target:{value:"作者未保存的内容"}});
  publishRuleCommit("cli-overlap");
  fireEvent.click(await screen.findByRole("button",{name:"核对最新版本"}));
  await screen.findByText("冲突：正文优先");
  expect(screen.getByRole("textbox",{name:"规范内容"})).toHaveProperty("value","作者未保存的内容");
  expect(screen.queryByRole("button",{name:"合并不冲突的草稿"})).toBeNull();
  expect(screen.getByRole("button",{name:"保存规范"})).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByRole("button",{name:"复制未保存草稿"}));await waitFor(()=>expect(copy).toHaveBeenCalledTimes(1));
  expect(JSON.parse(copy.mock.calls[0][0])).toMatchObject({expectedRevision:2,expectedVersionToken:token,rules:[{id:a.id,body:"作者未保存的内容"}]});
  expect(invoke.mock.calls.filter(call=>call[0]==="novel_creative_rules_save")).toHaveLength(0);
});
