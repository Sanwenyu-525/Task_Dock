import { describe, expect, it } from "vitest";
import type { ScheduleNode } from "../../../../lib/developmentLifecycleDelivery";
import { DAY, instant, scheduleImpact } from "./scheduleImpact";

const date = (n: number) => "2026-12-" + String(n).padStart(2, "0");
const node = (id: string, start: number, due: number, ...predecessors: string[]): ScheduleNode => ({
  id, title: id, startAt: date(start), dueAt: date(due), predecessors, status: "pending", planId: null, missing: 0,
});
const now = Date.parse(date(1));

describe("多级依赖影响", () => {
  it("并行分支汇合取最晚完成时间，余量抵消部分延后，同一项只统计一次", () => {
    const nodes = [node("a",1,2),node("b",3,5,"a"),node("c",2,3,"a"),node("d",5,6,"b","c"),node("e",12,13,"d")];
    const result = scheduleImpact(nodes,"a",4,now);
    expect(result.downstream.map(r => r.extra)).toEqual([3*DAY,4*DAY,3*DAY,0]);
    expect(result.downstream[2].driver).toBe("b");
    expect(result.downstream[2].finish).toBe(Date.parse(date(9)));
    const reverse = scheduleImpact(nodes,"d",0,now);
    expect(reverse.upstream.map(r => r.node.id)).toEqual(["b","c","a"]);
    expect(reverse.upstream[2].path().map(n => n.id)).toEqual(["a","b","d"]);
    expect(nodes[3].dueAt).toBe(date(6));
  });
  it("区分现有逾期和新增影响，已完成节点截断传播", () => {
    const nodes = [node("a",1,2),node("b",3,5,"a"),{...node("c",5,6,"b"),status:"completed"},node("d",6,7,"c")];
    const result = scheduleImpact(nodes,"a",2,Date.parse(date(6)));
    expect(result.downstream).toHaveLength(1);
    expect(result.downstream[0].late).toBe(5*DAY);
    expect(result.downstream[0].extra).toBe(2*DAY);
    expect(scheduleImpact(nodes,"d",0,now).upstream).toHaveLength(0);
  });
  it("未知日期、丢失前置和无效日期不被推断为完整排期", () => {
    const result = scheduleImpact([{...node("a",1,2),dueAt:null}, {...node("b",2,3,"a"),missing:1}],"a",0,now);
    expect(result.focus.finish).toBeNull();
    expect(result.downstream[0].uncertain).toBe(true);
    expect(instant("2026-02-30")).toBeNull();
    expect(instant("2026-12-02T08:00:00+08:00")).toBe(instant("2026-12-02T00:00:00Z"));
  });
  it("阶段按原计划推算，不把过去的阶段当作未完成", () => {
    const a = {...node("a",1,2),status:null};
    expect(scheduleImpact([a],"a",0,now+10*DAY).focus.late).toBe(0);
  });
  it("拒绝损坏的循环和缺失节点", () => {
    expect(() => scheduleImpact([node("a",1,2,"b"),node("b",1,2,"a")],"a",0,now)).toThrow(/循环/);
    expect(() => scheduleImpact([node("a",1,2,"b")],"a",0,now)).toThrow(/不完整/);
  });
});
