// Real migrated mobile SQLite, synthetic pinned native transport only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as SecureStore from "expo-secure-store";
import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import { getSetting, setSetting } from "../../../db/kv";
import { loadConnection, migrateConnectionAddress, readToken, saveConnection, connectionSignal } from "../../../db/syncConnection";
import { saveSyncCursor, loadSyncCursor } from "../../../db/sync";
import { createTask, getTask } from "../../../db/tasks";
import { NOVEL_DRAFT_OUTBOX_KEY, NOVEL_SEARCH_HISTORY_KEY } from "../../../db/novels";
import { novelDraftDestination } from "../novelDraftDestination";
import { normalizeAddressMigration } from "../addressMigration";
import type { SecureHttpNative } from "../secureFetch";
import { syncNow } from "../engine";
import { AAD_PULL, deriveSyncKey, encryptEnvelope } from "../crypto";
import type { FetchLike } from "../client";

vi.mock("../../../notifications/reminderEngine", () => ({rescheduleAllReminders:vi.fn(async()=>undefined)}));

const token="a".repeat(64), pin="b".repeat(64);
const META_KEY="sync.connection.v1";
const meta={baseUrl:"https://192.0.2.1:47822",host:"192.0.2.1",port:47822,serverName:"synthetic-desktop",
  deviceId:"synthetic-device",platform:"android",instanceId:"instanceabc123",fingerprint:"12345678",
  tlsFingerprint:pin,pairedAt:"2026-12-28T00:00:00Z"};
const good={ok:true,api_version:2,device_id:meta.deviceId,instance_id:meta.instanceId};
const target="https://100.64.0.1:47822";
const syntheticNative=(body:unknown=good,status=200):SecureHttpNative=>({
  request:vi.fn(async()=>({status,body:JSON.stringify(body),observedFingerprint:pin})),
  cancel:vi.fn(),lastServerFingerprint:pin,
});
async function snapshot() {
  const db=getDatabase();
  const tables=["tasks","outbox","sync_conflicts","novel_projects","novel_chapters","novel_companion_snapshots",
    "novel_annotations","novel_annotation_cursors","novel_intake_submissions"];
  const rows=Object.fromEntries(await Promise.all(tables.map(async table=>[table,await db.getAllAsync(`SELECT * FROM ${table} ORDER BY rowid`)])));
  const kv=await db.getAllAsync("SELECT * FROM kv WHERE key<>? ORDER BY key",[META_KEY]);
  return {rows,kv};
}
async function seedData() {
  const db=getDatabase(), destination=novelDraftDestination(await loadConnection())!;
  await createTask({title:"synthetic local task"});
  await saveSyncCursor("89");
  await setSetting(NOVEL_DRAFT_OUTBOX_KEY,JSON.stringify({project:{chapter:{destination,content:"synthetic pending draft",consent:true}}}));
  await setSetting(NOVEL_SEARCH_HISTORY_KEY,JSON.stringify(["synthetic recent search"]));
  await db.runAsync("INSERT INTO novel_projects(id,name,created_at,updated_at,server_rev) VALUES('p','synthetic project',1,1,80)");
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at,server_rev) VALUES('c','p','synthetic chapter','synthetic mirror',1,1,81)");
  await db.runAsync("INSERT INTO novel_companion_snapshots(project_id,payload,generated_at,server_rev) VALUES('p','{}',1,80)");
  await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state) VALUES('draft-op','novel_draft','c',81,?,1,'pending')",
    [JSON.stringify({destination,content:"queued synthetic"})]);
  await db.runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,server_json,created_at) VALUES('conflict-op','novel_draft','c','conflict','{}',1)");
  await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,server_rev,pending_json) VALUES(?,'a','p','c',0,'{}',82,'{}')",[destination]);
  await db.runAsync("INSERT INTO novel_annotation_cursors(destination,cursor,complete) VALUES(?,'83',1)",[destination]);
  await db.runAsync("INSERT INTO novel_intake_submissions(id,project_id,chapter_id,paragraph_index,payload_json,payload_hash,destination,delivery_state,prepared_at,receipt_status,receipt_revision) VALUES('submission','p','c',0,'{}',?,?,'queued',1,'received',4)",["c".repeat(64),destination]);
}
beforeEach(async()=>{await closeDatabase();await openDatabase();await saveConnection({token,meta});await seedData();});
afterEach(async()=>{vi.restoreAllMocks();await closeDatabase();});

describe("strict same-device address migration",()=>{
  it("normalizes only canonical HTTPS host/port and preserves existing port",()=>{
    expect(normalizeAddressMigration("https://100.64.0.1:47823",47822)).toEqual({host:"100.64.0.1",port:47823,baseUrl:"https://100.64.0.1:47823"});
    expect(normalizeAddressMigration("Desktop.Example",47888)?.baseUrl).toBe("https://desktop.example:47888");
    for(const invalid of ["http://host:47822","https://host/path","https://host/","https://user@host","host?x=1","host#x","host:0","host:65536",
      "127.1","2130706433","0x7f000001","001.2.3.4","999.1.2.3","name..local","[::1]:47822","ftp://host","host:2e3"]){
      expect(normalizeAddressMigration(invalid,47822),invalid).toBeNull();
    }
  });
  it("updates only address with the same pinned authorization, all other data and credentials unchanged",async()=>{
    const old=await loadConnection();const oldSignal=connectionSignal();
    const raw=JSON.parse((await getSetting(META_KEY))!);raw.futureUnknownField={keep:true};await setSetting(META_KEY,JSON.stringify(raw));
    const before=await snapshot(), native=syntheticNative();
    const storeWrite=vi.spyOn(SecureStore,"setItemAsync"),storeDelete=vi.spyOn(SecureStore,"deleteItemAsync");
    const result=await migrateConnectionAddress(old!,target,{native});
    expect(result).toEqual({...old,baseUrl:target,host:"100.64.0.1",port:47822});
    expect(await loadConnection()).toEqual(result);
    expect(JSON.parse((await getSetting(META_KEY))!)).toEqual({...raw,baseUrl:target,host:"100.64.0.1",port:47822});
    expect(native.request).toHaveBeenCalledWith(expect.objectContaining({url:target+"/v1/ping",method:"GET",pin,
      headers:{Accept:"application/json",Authorization:"Bearer "+token}}));
    expect(await readToken()).toBe(token);expect(storeWrite).not.toHaveBeenCalled();expect(storeDelete).not.toHaveBeenCalled();
    expect(oldSignal.aborted).toBe(true);expect(connectionSignal().aborted).toBe(false);
    expect(await snapshot()).toEqual(before);expect(await loadSyncCursor()).toBe("89");
  });
  it.each([
    [{...good,device_id:"other"},200,"candidate_identity_mismatch"],
    [{...good,instance_id:"otherinstance"},200,"candidate_identity_mismatch"],
    [{...good,instance_id:undefined},200,"candidate_identity_mismatch"],
    [{...good,api_version:1},200,"candidate_identity_mismatch"],
    [{ok:true},200,"candidate_identity_mismatch"],
    [{error:"unauthorized"},401,"candidate_unauthorized"],
    [{error:"disabled"},403,"candidate_unauthorized"],
    [{error:"unavailable"},503,"candidate_unavailable"],
  ] as const)("rejects candidate identity/status without re-pair/reset/old cancellation",async(body,status,code)=>{
    const old=await loadConnection(), oldSignal=connectionSignal(), before=await snapshot();
    await expect(migrateConnectionAddress(old!,target,{native:syntheticNative(body,status)})).rejects.toMatchObject({code});
    expect(await loadConnection()).toEqual(old);expect(await readToken()).toBe(token);
    expect(connectionSignal()).toBe(oldSignal);expect(oldSignal.aborted).toBe(false);expect(await snapshot()).toEqual(before);
  });
  it("pin mismatch never switches route or changes original auth marker",async()=>{
    const old=await loadConnection(),oldSignal=connectionSignal(),before=await snapshot();
    const native=syntheticNative();vi.mocked(native.request).mockRejectedValueOnce(Object.assign(new Error("synthetic pin mismatch"),{code:"E_PIN_MISMATCH"}));
    await expect(migrateConnectionAddress(old!,target,{native})).rejects.toMatchObject({code:"tls_pin_mismatch"});
    expect(await loadConnection()).toEqual(old);expect(await snapshot()).toEqual(before);
    expect(oldSignal.aborted).toBe(false);expect(await readToken()).toBe(token);
  });
  it.each([{instanceId:""},{tlsFingerprint:""},{tlsFingerprint:"invalid"}])("fails closed with incomplete legacy trust without contacting candidate",async(patch)=>{
    await saveConnection({token,meta:{...meta,...patch}});
    const old=await loadConnection(),before=await snapshot(),native=syntheticNative();
    await expect(migrateConnectionAddress(old!,target,{native})).rejects.toMatchObject({code:"migration_unverified_pair"});
    expect(native.request).not.toHaveBeenCalled();expect(await loadConnection()).toEqual(old);expect(await snapshot()).toEqual(before);
  });
  it("failed address CAS leaves old route, token, cursor, outbox, and signal intact",async()=>{
    const old=await loadConnection(),oldSignal=connectionSignal(),before=await snapshot();
    await getDatabase().execAsync(`CREATE TRIGGER reject_address BEFORE UPDATE ON kv WHEN NEW.key='sync.connection.v1'
      BEGIN SELECT RAISE(ABORT,'fixture address commit rejected'); END;`);
    await expect(migrateConnectionAddress(old!,target,{native:syntheticNative()})).rejects.toThrow("fixture address commit rejected");
    expect(await loadConnection()).toEqual(old);expect(await readToken()).toBe(token);
    expect(connectionSignal()).toBe(oldSignal);expect(oldSignal.aborted).toBe(false);expect(await snapshot()).toEqual(before);
  });
  it("a late candidate cannot override a newer verified address",async()=>{
    const old=await loadConnection(),before=await snapshot(), slow=syntheticNative();
    let started!:()=>void;let finish!:(value:Awaited<ReturnType<SecureHttpNative["request"]>>)=>void;
    const seen=new Promise<void>(resolve=>{started=resolve;});
    vi.mocked(slow.request).mockImplementation(()=>new Promise(resolve=>{finish=resolve;started();}));
    const pending=migrateConnectionAddress(old!,target,{native:slow});
    await seen;
    const newer=await migrateConnectionAddress(old!,"https://100.64.0.2:47822",{native:syntheticNative()});
    finish({status:200,body:JSON.stringify(good),observedFingerprint:pin});
    await expect(pending).rejects.toMatchObject({code:"cancelled"});
    expect(await loadConnection()).toEqual(newer);expect(newer.baseUrl).toBe("https://100.64.0.2:47822");
    expect(await snapshot()).toEqual(before);expect(await readToken()).toBe(token);
  });
  it("token replaced during probe cannot commit the candidate address",async()=>{
    const old=await loadConnection(),oldSignal=connectionSignal(),before=await snapshot(),native=syntheticNative();
    let started!:()=>void;let finish!:(value:Awaited<ReturnType<SecureHttpNative["request"]>>)=>void;
    const seen=new Promise<void>(resolve=>{started=resolve;});
    vi.mocked(native.request).mockImplementation(()=>new Promise(resolve=>{finish=resolve;started();}));
    const pending=migrateConnectionAddress(old!,target,{native});
    await seen;
    await SecureStore.setItemAsync("taskdock.sync.token.v1","d".repeat(64));
    finish({status:200,body:JSON.stringify(good),observedFingerprint:pin});
    await expect(pending).rejects.toMatchObject({code:"cancelled"});
    expect(await loadConnection()).toEqual(old);expect(await readToken()).toBe("d".repeat(64));
    expect(connectionSignal()).toBe(oldSignal);expect(await snapshot()).toEqual(before);
  });
  it("same exact verified address does not cancel old work or mutate data",async()=>{
    const old=await loadConnection(),oldSignal=connectionSignal(),before=await snapshot(),native=syntheticNative();
    expect(await migrateConnectionAddress(old!,old!.baseUrl,{native})).toEqual(old);
    expect(native.request).toHaveBeenCalledTimes(1);expect(connectionSignal()).toBe(oldSignal);
    expect(oldSignal.aborted).toBe(false);expect(await snapshot()).toEqual(before);
  });
  it("old sync pull response arriving after address commit cannot update local mirror or cursor",async()=>{
    const old=await loadConnection();
    let started!:()=>void;let release!:()=>void;
    const sent=new Promise<void>(resolve=>{started=resolve;});
    const ready=new Promise<void>(resolve=>{release=resolve;});
    const transport:FetchLike=async()=>{started();await ready;return {ok:true,status:200,json:async()=>encryptEnvelope(
      await deriveSyncKey(token),AAD_PULL,{cursor:"101",changes:[{entity:"task",id:"late-old",rev:101,deleted:false,updated_at:1,fields:{title:"late fixture"}}]})};};
    const pending=syncNow({fetchImpl:transport});
    await sent;
    await migrateConnectionAddress(old!,target,{native:syntheticNative()});
    release();
    await expect(pending).rejects.toMatchObject({code:"cancelled"});
    expect(await getTask("late-old")).toBeNull();
    expect(await loadSyncCursor()).toBe("89");expect(await readToken()).toBe(token);
  });
});
