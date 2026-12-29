import { describe,expect,it } from "vitest";
import { holdLegacyDraftOutboxRaw,readLegacyDraftOutboxSlot,sameLegacyDraftOutboxRecord } from "../legacyNovelDraftOutboxRaw";
import type { NovelDraftOutboxRecord } from "../novelDraftOutbox";

const destination=JSON.stringify(["instance","device","a".repeat(64)]);
function record(projectId:string,chapterId:string):NovelDraftOutboxRecord {
  return {projectId,chapterId,title:"章",content:"body",draftSavedAt:1,sentAt:2,baseUpdatedAt:null,
    status:"pending",destination,baseContent:"original",reviewIssueIds:["issue"]};
}

describe("legacy draft raw slot member boundaries",()=>{
  it.each(["__proto__", "constructor", 'p."branch\\]'])("opaque JSON keys %s stay own keys and editing is exactly local",projectId=>{
    const chapterId='c."\\}[]',original='{ "unrelated": { "literal": "x,}\\"y", "huge": 900719925474099312345 } }';
    const first=record(projectId,chapterId);
    const created=readLegacyDraftOutboxSlot(original,projectId,chapterId).replace(first);
    const map=JSON.parse(created) as Record<string,Record<string,unknown>>;
    expect(Object.prototype.hasOwnProperty.call(map,projectId)).toBe(true);
    expect(map[projectId][chapterId]).toEqual(first);
    expect(created).toContain('"literal": "x,}\\"y", "huge": 900719925474099312345');
    const loaded=readLegacyDraftOutboxSlot(created,projectId,chapterId);
    expect(sameLegacyDraftOutboxRecord(loaded.record,first)).toBe(true);
    expect(loaded.remove()).toBe(original);
  });

  it("only a recognized record is held: duplicate location and broken sibling raw bytes remain unchanged",()=>{
    const good=record("p","good"),broken='"bad": { "content":"unrecognized", "huge":900719925474099312345 }';
    const dup='"same":{"opaque":1},"same":{"opaque":2}';
    const raw=`{ "p": { "good": ${JSON.stringify(good)}, ${broken}, ${dup} } }`;
    const held=holdLegacyDraftOutboxRaw(raw)!;
    expect(held).toContain(broken);expect(held).toContain(dup);
    expect(readLegacyDraftOutboxSlot(held,"p","good").record).toEqual({...good,held:true});
    expect(()=>readLegacyDraftOutboxSlot(held,"p","same")).toThrow("原始数据已保留");
    expect(()=>readLegacyDraftOutboxSlot(held,"p","bad")).toThrow("原始数据已保留");
  });

  it("same-timestamp different baseline and review association are different observed versions",()=>{
    const old=record("p","c");
    expect(sameLegacyDraftOutboxRecord(old,{...old,baseContent:"different"})).toBe(false);
    expect(sameLegacyDraftOutboxRecord(old,{...old,reviewIssueIds:["another"]})).toBe(false);
    expect(sameLegacyDraftOutboxRecord(old,{...old,held:true})).toBe(false);
  });
});
