// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleItem, FIXTURE_TIME } from "./lifecycleFixtures.testHelpers";
import type { LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";
const api=vi.hoisted(()=>({queryLifecycleGraph:vi.fn()}));
vi.mock("../../../../lib/developmentLifecycleTrace",async(original)=>({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(),queryLifecycleGraph:api.queryLifecycleGraph,
}));
import LifecycleGraphView from "./LifecycleGraphView";
const center=lifecycleItem("issue","root","来源需求");
const a=lifecycleItem("feature","a","分支 A"); const b=lifecycleItem("feature","b","分支 B");
const shared=lifecycleItem("task","shared","共享任务"); const onlyA=lifecycleItem("task","only-a","A 独有任务");
const onlyB=lifecycleItem("task","only-b","B 独有任务");
const edge=(from:typeof center,to:typeof center,id:string):LifecycleTraceEdge=>({id,from:from.ref,to:to.ref,relation:"related",origin:"persisted",sourceRef:null,via:[],writable:false});
const direct=[edge(center,a,"ra"),edge(center,b,"rb")];
const all=[...direct,edge(a,shared,"as"),edge(b,shared,"bs"),edge(a,onlyA,"aa"),edge(b,onlyB,"bb")];
const page=(depth:number)=>({workspaceProjectId:"root-a",center:center.ref,nodes:depth===1?[center,a,b]:[center,a,b,shared,onlyA,onlyB,shared],
  edges:depth===1?direct:[...all,all[0]],coverage:{state:"complete",loaded:depth===1?3:6,total:null,truncated:true,observedAt:FIXTURE_TIME}});
function view(onList=vi.fn()) {return <LifecycleGraphView request={{workspaceProjectId:"root-a"}} center={center.ref} items={[center,a,b]}
  active revision={0} readOnly onSelect={vi.fn()} onOpen={vi.fn()} onList={onList} onChanged={vi.fn()} />;}
beforeEach(()=>{vi.resetAllMocks();api.queryLifecycleGraph.mockImplementation(async({depth}:{depth:number})=>page(depth));});
afterEach(cleanup);
async function choose(user:ReturnType<typeof userEvent.setup>,name:string) {
  await user.click(screen.getByRole("combobox",{name:"关系分支"}));
  await user.click(screen.getByRole("option",{name:`功能 · ${name}`}));
}
describe("关系图按分支操作",()=>{
  it("工具条用键盘展开/收起，共享节点直到最后来源收起才隐藏且不重复读取二跳",async()=>{
    const user=userEvent.setup();render(view());
    await screen.findByRole("button",{name:"分支 A"});
    expect(screen.queryByRole("button",{name:"共享任务"})).toBeNull();
    await choose(user,"分支 A");
    screen.getByRole("button",{name:"展开选中分支"}).focus();await user.keyboard("{Enter}");
    await screen.findByRole("button",{name:"A 独有任务"});
    expect(screen.getAllByRole("button",{name:"共享任务"})).toHaveLength(1);
    expect(screen.queryByRole("button",{name:"B 独有任务"})).toBeNull();
    await choose(user,"分支 B");await user.click(screen.getByRole("button",{name:"展开选中分支"}));
    await screen.findByRole("button",{name:"B 独有任务"});
    expect(api.queryLifecycleGraph).toHaveBeenCalledTimes(2);
    await choose(user,"分支 A");await user.click(screen.getByRole("button",{name:"收起选中分支"}));
    expect(screen.queryByRole("button",{name:"A 独有任务"})).toBeNull();
    expect(screen.getAllByRole("button",{name:"共享任务"})).toHaveLength(1);
    await choose(user,"分支 B");screen.getByRole("button",{name:"收起选中分支"}).focus();await user.keyboard("{Enter}");
    await waitFor(()=>expect(screen.queryByRole("button",{name:"共享任务"})).toBeNull());
    expect(screen.getByText(/已达到局部上限/)).toBeTruthy();
    await user.click(screen.getByText("查看关系与来源（键盘与窄屏列表）"));
    expect(screen.getByRole("button",{name:"来源需求 → 相关 → 分支 A"})).toBeTruthy();
    expect(api.queryLifecycleGraph.mock.calls.every(([request])=>request.maxNodes===80&&request.maxEdges===160)).toBe(true);
  });
  it("分支读取失败可重试并保留返回列表入口",async()=>{
    const user=userEvent.setup();const onList=vi.fn();
    api.queryLifecycleGraph.mockResolvedValueOnce(page(1)).mockRejectedValueOnce(new Error("局部关系读取失败")).mockResolvedValue(page(2));
    render(view(onList));await screen.findByRole("button",{name:"分支 A"});
    await choose(user,"分支 A");await user.click(screen.getByRole("button",{name:"展开选中分支"}));
    await screen.findByRole("alert");await user.click(screen.getByRole("button",{name:"重试关系图"}));
    await screen.findByRole("button",{name:"A 独有任务"});
    await user.click(screen.getByRole("button",{name:"返回列表"}));expect(onList).toHaveBeenCalled();
  });
});
