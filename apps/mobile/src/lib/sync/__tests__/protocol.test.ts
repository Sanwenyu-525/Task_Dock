// 同步协议纯函数测试：三态补丁、响应解析、冲突分类。
import { describe, expect, it } from "vitest";

import { AppError } from "../../errors";
import {
  assertExactPushReceipt,
  assertUniquePushOperationIds,
  buildPatchPayload,
  classifyConflict,
  parsePullResult,
  parsePushResult,
  type Change,
  type Op,
} from "../protocol";

describe("buildPatchPayload（三态补丁）", () => {
  it("undefined 缺失 / null 保留 / 有值写入", () => {
    const payload = buildPatchPayload({
      keep: "值",
      clear: null,
      skip: undefined,
      count: 3,
      flag: true,
      tags: ["a", "b"],
    });
    expect(payload).toEqual({ keep: "值", clear: null, count: 3, flag: true, tags: ["a", "b"] });
  });

  it("NaN/Infinity 拒绝（JSON 化会变 null，读者会误以为清空）", () => {
    expect(() => buildPatchPayload({ bad: NaN })).toThrow(AppError);
    expect(() => buildPatchPayload({ bad: Infinity })).toThrow(AppError);
  });

  it("不受支持的类型拒绝", () => {
    expect(() => buildPatchPayload({ bad: { nested: true } })).toThrow(AppError);
    expect(() => buildPatchPayload({ bad: [1, 2] })).toThrow(AppError);
  });

  it("数组只接受字符串数组并复制一份", () => {
    const tags = ["a"];
    const payload = buildPatchPayload({ tags });
    tags.push("b");
    expect(payload.tags).toEqual(["a"]);
  });
});

const change: Change = {
  entity: "task",
  id: "t-1",
  rev: 3,
  deleted: false,
  fields: { title: "x" },
  updated_at: 1,
};

describe("parsePullResult", () => {
  it("合法响应解析", () => {
    const result = parsePullResult({ cursor: "9", changes: [change] });
    expect(result.cursor).toBe("9");
    expect(result.changes).toHaveLength(1);
  });

  it("only exact numeric annotationKindVersion 2 is a valid capability, never a pseudo entity", () => {
    const legacy={cursor:"9",changes:[],supportedEntities:["novel_annotation"]};
    for(const annotationKindVersion of [undefined,null,false,1,3,"2",[],{version:2}]){
      expect(parsePullResult({...legacy,annotationKindVersion})).not.toHaveProperty("annotationKindVersion");
    }
    expect(parsePullResult({...legacy,annotationKindVersion:2})).toMatchObject({
      cursor:"9",supportedEntities:["novel_annotation"],annotationKindVersion:2,
    });
    expect(parsePullResult({...legacy,supportedEntities:["novel_annotation","annotationKindVersion:2"]}))
      .not.toHaveProperty("annotationKindVersion");
    const fields={projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"原文",note:"想法",
      anchorHash:null,chapterHash:null,timestamp:1,kind:"excerpt"};
    expect(parsePullResult({...legacy,annotationKindVersion:2,changes:[
      {entity:"novel_annotation",id:"example",rev:3,deleted:false,fields,updated_at:1},
    ]}).changes[0].fields).toEqual(fields);
  });

  it("缺 cursor/changes、字段类型错误时抛 validation", () => {
    expect(() => parsePullResult({})).toThrow(AppError);
    expect(() => parsePullResult({ cursor: 1, changes: [] })).toThrow(AppError);
    expect(() => parsePullResult({ cursor: "1", changes: [{ ...change, rev: "3" }] })).toThrow(AppError);
    expect(() => parsePullResult({ cursor: "1", changes: [{ ...change, deleted: 1 }] })).toThrow(AppError);
  });

  it("小说只读实体（v170）可解析，未知实体仍按 validation 拒绝", () => {
    const result = parsePullResult({
      cursor: "12",
      changes: [
        { entity: "novel_project", id: "p1", rev: 10, deleted: false, fields: { name: "雾港纪事" }, updated_at: 1 },
        { entity: "novel_volume", id: "v1", rev: 11, deleted: false, fields: { projectId: "p1" }, updated_at: 1 },
        { entity: "novel_chapter", id: "c1", rev: 12, deleted: false, fields: { content: "正文" }, updated_at: 1 },
      ],
    });
    expect(result.changes.map((item) => item.entity)).toEqual([
      "novel_project",
      "novel_volume",
      "novel_chapter",
    ]);
    expect(() =>
      parsePullResult({ cursor: "1", changes: [{ ...change, entity: "novel_unknown" }] }),
    ).toThrow(AppError);
  });
});

const op: Op = {
  op_id: "op-1",
  entity: "task",
  id: "t-1",
  base_rev: 3,
  patch: { title: "x" },
};

describe("exact receipt settlement, independent of legacy decoding",()=>{
  const second:Op={...op,op_id:"op-2",id:"t-2"};
  const conflict={op_id:second.op_id,reason:"revision_mismatch" as const,server_record:null};
  it("one result per exact operation, in arbitrary order",()=>{
    expect(()=>assertExactPushReceipt({ack:[op.op_id],conflicts:[conflict]},[second,op])).not.toThrow();
  });
  it.each([
    {ack:["op-1","op-1"],conflicts:[conflict]},
    {ack:["op-1","other"],conflicts:[conflict]},
    {ack:["op-1","op-2"],conflicts:[conflict]},
    {ack:["op-1"],conflicts:[conflict,conflict]},
    {ack:["op-1"],conflicts:[{...conflict,op_id:"other"}]},
    {ack:["op-1"],conflicts:[]},
  ])("ambiguous/missing batch result never settles: %j",receipt=>{
    expect(()=>assertExactPushReceipt(receipt,[op,second])).toThrow(/回执无法精确核对/);
  });
  it("duplicate/blank outgoing identity fails closed before a push",()=>{
    expect(()=>assertUniquePushOperationIds([op,{...second,op_id:op.op_id}])).toThrow(/操作身份无法核对/);
    expect(()=>assertUniquePushOperationIds([{...op,op_id:" "}])).toThrow(/操作身份无法核对/);
  });
});

describe("parsePushResult 与冲突分类", () => {
  it("ack + 显式 reason 原样保留", () => {
    const result = parsePushResult(
      { ack: ["op-1"], conflicts: [{ op_id: "op-2", reason: "revision_mismatch", server_record: change }] },
      [op],
    );
    expect(result.ack).toEqual(["op-1"]);
    expect(result.conflicts[0].reason).toBe("revision_mismatch");
  });

  it("服务端缺 reason 字段时按 op 语义归类；显式 unknown 原样保留", () => {
    // 无 reason → 客户端根据 op 与服务端记录归类。
    const classified = parsePushResult(
      { ack: [], conflicts: [{ op_id: "op-1", server_record: { ...change, deleted: true } }] },
      [op],
    );
    expect(classified.conflicts[0].reason).toBe("deleted_on_server");
    // 显式 unknown 是合法枚举值：不重猜。
    const explicit = parsePushResult(
      { ack: [], conflicts: [{ op_id: "op-1", reason: "unknown", server_record: { ...change, deleted: true } }] },
      [op],
    );
    expect(explicit.conflicts[0].reason).toBe("unknown");
  });

  it("classifyConflict：缺记录/已删/版本不齐", () => {
    expect(classifyConflict(op, null)).toBe("record_missing");
    expect(classifyConflict(op, { ...change, deleted: true })).toBe("deleted_on_server");
    expect(classifyConflict(op, { ...change, rev: 9 })).toBe("revision_mismatch");
    expect(classifyConflict(op, change)).toBe("unknown");
  });

  it("intake-only opaque server snapshot remains compatible for the actual same-entity op", () => {
    const intake: Op = { ...op, entity:"novel_mobile_intake", id:"submission" };
    expect(parsePushResult({ack:[],conflicts:[{op_id:intake.op_id,reason:"source_missing",
      server_record:{entity:"novel_mobile_intake",opaque:"legacy server data"}}]},[intake]).conflicts)
      .toEqual([{op_id:intake.op_id,reason:"source_missing",server_record:null}]);
  });

  it.each(["novel_draft","task"] as const)("a %s op cannot treat a foreign intake record as a null conflict",entity=>{
    const sent:Op={...op,entity};
    expect(()=>parsePushResult({ack:[],conflicts:[{op_id:sent.op_id,reason:"record_missing",
      server_record:{entity:"novel_mobile_intake",opaque:"unexpected"}}]},[sent]))
      .toThrow(/回执记录类型与待发送操作不一致/);
  });

  it("known but foreign pullable entity is rejected; legitimate same-entity life-name target remains valid",()=>{
    expect(()=>parsePushResult({ack:[],conflicts:[{op_id:op.op_id,reason:"revision_mismatch",
      server_record:{...change,entity:"note"}}]},[op])).toThrow(/回执记录类型与待发送操作不一致/);
    const life:Op={...op,entity:"life_item",id:"local-item"};
    const existing:Change={...change,entity:"life_item",id:"server-item",fields:{name:"同名商品"}};
    expect(parsePushResult({ack:[],conflicts:[{op_id:life.op_id,reason:"life_item_name_conflict",
      server_record:existing}]},[life]).conflicts[0].server_record).toEqual(existing);
  });

  it("真实小说草稿拒绝明确 null 快照；不影响正确 ACK 及冲突解析",()=>{
    const draft:Op={...op,entity:"novel_draft",id:"p:c"};
    expect(parsePushResult({ack:[],conflicts:[{op_id:draft.op_id,reason:"record_missing",
      server_record:null}]},[draft]).conflicts).toEqual([{op_id:draft.op_id,reason:"record_missing",server_record:null}]);
    expect(parsePushResult({ack:[draft.op_id],conflicts:[]},[draft]).ack).toEqual([draft.op_id]);
  });

  it("非法响应抛 validation", () => {
    expect(() => parsePushResult({}, [op])).toThrow(AppError);
    expect(() => parsePushResult({ ack: [1], conflicts: [] }, [op])).toThrow(AppError);
  });
});
