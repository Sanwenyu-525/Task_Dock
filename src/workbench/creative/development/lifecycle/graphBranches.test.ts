import { describe, expect, it } from "vitest";
import { lifecycleRefKey } from "../../../../lib/developmentLifecycle";
import type { LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";
import { lifecycleItem } from "./lifecycleFixtures.testHelpers";
import { graphBranches } from "./graphBranches";

describe("局部图分支投影", () => {
  it("共享节点由仍展开的分支保留，重复节点和边去重，不把派生路径当作展开来源", () => {
    const [center,a,b,shared,leaf]=["root","a","b","shared","leaf"].map((id)=>lifecycleItem("issue",id,id));
    const edge=(from:typeof center,to:typeof center,id:string):LifecycleTraceEdge=>({id,from:from.ref,to:to.ref,relation:"related",origin:"persisted",sourceRef:null,via:[],writable:false});
    const edges=[edge(center,a,"ra"),edge(center,b,"rb"),edge(a,shared,"as"),edge(b,shared,"bs"),edge(a,leaf,"al")];
    const derived={...edge(center,leaf,"derived"),origin:"derived_path" as const,via:[a.ref]};
    const project=(open:string[])=>graphBranches(center.ref,[center,a,b,shared,leaf,shared],[...edges,edges[0],derived],new Set(open),false,2);
    expect(project([]).nodes.map((n)=>n.ref.id)).toEqual(["root","a","b"]);
    const both=project([lifecycleRefKey(a.ref),lifecycleRefKey(b.ref),lifecycleRefKey(a.ref)]);
    expect(both.nodes).toHaveLength(5); expect(both.edges).toHaveLength(6);
    const bOnly=project([lifecycleRefKey(b.ref)]);
    expect(bOnly.nodes.map((n)=>n.ref.id)).toEqual(["root","a","b","shared"]);
    expect(bOnly.edges.some((e)=>e.id==="derived")).toBe(false);
  });
  it("不会从边生成未加载节点，一跳结果保留服务端可读节点", () => {
    const center=lifecycleItem(); const remote=lifecycleItem("task","unloaded");
    const edge:LifecycleTraceEdge={id:"missing",from:center.ref,to:remote.ref,relation:"fixed_by",origin:"persisted",sourceRef:null,via:[],writable:false};
    const result=graphBranches(center.ref,[center],[edge],new Set(),true,2);
    expect(result.nodes).toEqual([center]); expect(result.edges).toEqual([]);
    const returned=lifecycleItem("feature","returned");
    expect(graphBranches(center.ref,[center,returned],[],new Set(),false,1).nodes).toHaveLength(2);
  });
});
