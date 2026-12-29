// Source-only regression for the exact production KV mutations. Test fixtures
// are synthetic; use the existing isolated SQLite harness, never app data.
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {closeDatabase,getDatabase,openDatabase} from "../database";
import {getSetting,setSetting} from "../kv";
import {getLocalDayKey} from "../../lib/novelDailyGoal";
import {
  HELD_LOCAL_PROGRESS_PREFIX, LOCAL_PROGRESS_PREFIX, getLocalNovelProgress,
  getNovelDailyWords, readNovelProgressAtSnapshot, readNovelDailyWordsAtSnapshot,
  reportNovelProgress, saveLocalNovelProgress, saveNovelProgressForDestination,
  recordNovelDailyWordsDeltaDetailed, withNovelProgressTransaction,
} from "../novelProgress";
import {captureNovelReadingEvent,getNovelReadingPosition,setNovelReadingPosition} from "../novels";
import {connectionSignal} from "../syncConnection";

const p="synthetic-raw-position", c="synthetic-chapter", D=new Date(2026,11,25,8,0,0).getTime();
const a=JSON.stringify(["fixture-A","device-A","a".repeat(64)]);
const b=JSON.stringify(["fixture-B","device-B","b".repeat(64)]);
const key=LOCAL_PROGRESS_PREFIX+p;
const held=(origin:string|null)=>HELD_LOCAL_PROGRESS_PREFIX+JSON.stringify([origin,p]);
const scoped=(origin:string)=>"novel.progressByDestination.v1."+JSON.stringify([origin,p]);
const daily="novel.dailyWords.v1."+p;
const resume="novel.lastRead."+p+".position";
const opaque='"unknown" : {"number":9007199254740993, "dup" : 1,"dup" : 2, "array":[1e+80,"\\u0061"]}';
const pos=(time=D,percent=29)=>({chapterId:c,chapterTitle:"合成章节",paragraphIndex:2,mode:"read" as const,percent,updatedAt:time});
const rawPosition=(origin?:string)=>
  "  "+JSON.stringify({...pos(),...(origin?{destination:origin}:{})}).slice(0,-1)+", "+opaque+" }\n";
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{await closeDatabase();});

describe("v1 original-byte progression records",()=>{
  it("normal private update changes only position fields; when source changes, hold the exact departing record",async()=>{
    const start=rawPosition();
    await setSetting(key,start);
    await expect(reportNovelProgress(p,{...pos(D+1,30),now:D+1})).resolves.toEqual({local:"saved",delivery:"local-only"});
    const updated=start.replace('"percent":29','"percent":30').replace('"updatedAt":'+D,'"updatedAt":'+(D+1));
    expect(await getSetting(key)).toBe(updated);
    expect(await getLocalNovelProgress(p)).toEqual(pos(D+1,30));
    await saveLocalNovelProgress(p,pos(D+2,40),a);
    expect(await getSetting(held(null))).toBe(updated);
    expect(JSON.parse((await getSetting(key))!).destination).toBe(a);
    expect(await getDatabase().getAllAsync("SELECT op_id FROM outbox WHERE entity='novel_progress'")).toEqual([]);
  });

  it("late same-source held update retains its own original fields and never copies into new active source",async()=>{
    const original=rawPosition(a);
    await setSetting(key,original);
    await saveLocalNovelProgress(p,pos(D+20,60),b);
    const before=await getSetting(key);
    expect(await getSetting(held(a))).toBe(original);
    await saveLocalNovelProgress(p,pos(D+10,49),a);
    expect(await getSetting(key)).toBe(before);
    expect(await getSetting(held(a))).toBe(original.replace('"percent":29','"percent":49').replace('"updatedAt":'+D,'"updatedAt":'+(D+10)));
    await saveLocalNovelProgress(p,pos(D+2,32),a);
    expect(await getSetting(held(a))).toContain('"percent":49');
  });

  it.each(["marked unknown","duplicate escaped identity","duplicate cursor","invalid root"] as const)(
    "rejects %s before moving/deleting any prior active value",async(kind)=>{
      const raw=kind==="marked unknown"?rawPosition().replace(", "+opaque,',"destination":"unverified", '+opaque):
        kind==="duplicate escaped identity"?rawPosition(a).replace(", "+opaque,',"destin\\u0061tion":'+JSON.stringify(a)+", "+opaque):
        kind==="duplicate cursor"?rawPosition().replace('"percent":29','"percent":31,"\\u0070ercent":29'):"[ ]";
      await setSetting(key,raw);
      await expect(saveLocalNovelProgress(p,pos(D+3,40),b)).rejects.toThrow("原始数据");
      expect(await getSetting(key)).toBe(raw);
      expect(await getSetting(held(null))).toBeNull();
      expect(await getSetting(held(a))).toBeNull();
      await expect(readNovelProgressAtSnapshot({db:getDatabase(),source:"local",destination:null},p)).rejects.toThrow("原始数据");
    },
  );

  it("scoped write retains unknown lexemes and rejects a slot carrying another source's proof",async()=>{
    const original=rawPosition(a);
    await setSetting(scoped(a),original);
    const write=(next:ReturnType<typeof pos>)=>withNovelProgressTransaction("接力位置",db=>saveNovelProgressForDestination(db,p,a,next));
    expect(await write(pos(D+1,40))).toBe(true);
    const after=original.replace('"percent":29','"percent":40').replace('"updatedAt":'+D,'"updatedAt":'+(D+1));
    expect(await getSetting(scoped(a))).toBe(after);
    expect(await write(pos(D,25))).toBe(false);
    expect(await getSetting(scoped(a))).toBe(after);
    const wrong=rawPosition(b);
    await setSetting(scoped(a),wrong);
    await expect(write(pos(D+5,80))).rejects.toThrow("原始数据");
    expect(await getSetting(scoped(a))).toBe(wrong);
    expect(await getSetting(scoped(b))).toBeNull();
  });

  it("daily counter updates only the known number and event metadata, never rounded future fields",async()=>{
    const day=getLocalDayKey(D);
    const original=' {"day":"'+day+'", "words":37,"latestEventAt":'+D+', '+opaque+' }\n';
    await setSetting(daily,original);
    expect(await recordNovelDailyWordsDeltaDetailed(p,13,D+2)).toMatchObject({local:"recorded",localWords:50,scope:"local-only"});
    const after=original.replace('"words":37','"words":50').replace('"latestEventAt":'+D,'"latestEventAt":'+(D+2));
    expect(await getSetting(daily)).toBe(after);
    expect(await getNovelDailyWords(p,D)).toBe(50);
    for(const bad of [after.replace('"words":50','"words":200,"words":50'),after.replace('"latestEventAt":'+(D+2),'"latestEventAt":"unknown"'),after.replace('"words":50','"words":9007199254740993')]){
      await setSetting(daily,bad);
      await expect(recordNovelDailyWordsDeltaDetailed(p,10,D+3)).rejects.toThrow("原始数据");
      expect(await getSetting(daily)).toBe(bad);
      await expect(readNovelDailyWordsAtSnapshot({db:getDatabase(),source:"local",destination:null},p,D)).rejects.toThrow("原始数据");
    }
  });

  it("ordinary private resume preserves top-level and nested event unknown fields; duplicate event order refuses the update",async()=>{
    const oldEvent='{"projectId":"'+p+'","epoch":"old-runtime","sequence":1,"observedAt":'+D+', '+opaque+' }';
    const before=' {"chapterId":"'+c+'","percent":0.4,"readingEvent":'+oldEvent+', '+opaque+' }\n';
    await setSetting(resume,before);
    const event=captureNovelReadingEvent(p,connectionSignal());
    expect(await setNovelReadingPosition(p,c,0.6,undefined,event)).toBe("saved");
    const newEvent=oldEvent.replace('"epoch":"old-runtime"','"epoch":'+JSON.stringify(event.epoch)).replace('"sequence":1','"sequence":'+event.sequence).replace('"observedAt":'+D,'"observedAt":'+event.observedAt);
    const after=before.replace('"percent":0.4','"percent":0.6').replace(oldEvent,newEvent);
    expect(await getSetting(resume)).toBe(after);
    expect(await getNovelReadingPosition(p)).toEqual({chapterId:c,percent:0.6});
    expect(await setNovelReadingPosition(p,c,0.6,undefined,event)).toBe("unchanged");
    const ambiguous=after.replace('"sequence":'+event.sequence,'"sequence":999,"\\u0073equence":'+event.sequence);
    await setSetting(resume,ambiguous);
    await expect(setNovelReadingPosition(p,c,0.7,undefined,captureNovelReadingEvent(p))).rejects.toThrow("原始数据");
    expect(await getSetting(resume)).toBe(ambiguous);
  });
});
