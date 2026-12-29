import {beforeEach,expect,it,vi} from "vitest";
import {closeDatabase,openDatabase,getDatabase} from "../database";
import {openVerifiedHistorySource} from "./novelHistorySourceFixture";
import {novelDraftDestination,NOVEL_MIRROR_DESTINATION_KEY} from "../../lib/sync/novelDraftDestination";
import {countPendingSyncOps,countPendingSyncWork} from "../sync";
import {setSetting} from "../kv";
import {getNovelAnnotations,saveNovelAnnotation,deleteNovelAnnotation,NOVEL_ANNOTATIONS_KEY} from "../novels";
import {saveScopedAnnotation,deleteScopedAnnotation,buildAnnotationOps,settleAnnotationOps,applyAnnotationPage,listScopedAnnotations,annotationCursor,readReaderAnnotations,updateScopedAnnotationNote,resolveScopedAnnotation,readAnnotationRecovery,formatAnnotationRecoveryText,listLocalAnnotationArchive,readLocalAnnotationArchivePage,readLocalAnnotationArchiveEntry} from "../novelAnnotationSync";
import {parsePullResult,parsePushResult,type Change,type Op} from "../../lib/sync/protocol";
import {saveConnection,connectionSignal} from "../syncConnection";
import {countCurrentAnnotationSyncWork,readAnnotationKindState,beginAnnotationKindHydration,recordAnnotationKindCapability} from "../novelAnnotationSync";
import {normalizeNovelAnnotations,listNovelBookAnnotations} from "../../lib/novelAnnotations";
import type {NovelProgressPermit} from "../novelProgress";
import {subscribeLocalChange} from "../../lib/sync/localChange";
async function scopedVersion(permit:NovelProgressPermit,id:string):Promise<string> {
  const value=(await readReaderAnnotations({},permit)).p.c[`0|${id}`];
  expect(value.scopedRecordVersion).toMatch(/^[0-9a-f]{64}$/);
  return value.scopedRecordVersion!;
}
const fields={projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"原文",note:"想法",anchorHash:null,chapterHash:null,timestamp:10};
const change=(op:Op,rev:number):Change=>({entity:"novel_annotation",id:op.id,rev,deleted:!!op.deleted,fields:op.patch,updated_at:10});
beforeEach(async()=>{await closeDatabase();await openDatabase()});
it("annotation-only saving counts sendable work; ACK waiting for pull is distinct, then clears",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  expect(await getDatabase().getAllAsync("SELECT * FROM outbox")).toEqual([]);
  const before=await getDatabase().getAllAsync("SELECT * FROM novel_annotations");
  expect(await countCurrentAnnotationSyncWork()).toEqual({verified:true,sendable:1,awaitingReadback:0,conflicts:0,blockedKind:0,kindCapability:"unknown"});
  expect(await countPendingSyncOps()).toBe(1);
  expect(await getDatabase().getAllAsync("SELECT * FROM novel_annotations")).toEqual(before);
  const [op]=await buildAnnotationOps(dest);
  expect(op.id).toBe(id);
  expect(await countPendingSyncOps()).toBe(1); // exact frozen retry remains eligible
  await settleAnnotationOps(dest,{ack:[op.op_id],conflicts:[]},[op]);
  expect((await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`]).toMatchObject({syncState:"pending"});
  expect(await countPendingSyncWork()).toEqual({pendingOps:0,annotationSendable:0,annotationReadbackPending:1,annotationVerified:true,annotationConflicts:0,protectedDrafts:0,annotationKindBlocked:0,annotationKindCapability:"unknown"});
  expect(await countPendingSyncOps()).toBe(0);
  expect(await buildAnnotationOps(dest)).toEqual([]);
  await applyAnnotationPage(dest,[change(op,5)],"5",true);
  expect((await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`]).toMatchObject({syncState:"synced"});
  expect(await countPendingSyncWork()).toEqual({pendingOps:0,annotationSendable:0,annotationReadbackPending:0,annotationVerified:true,annotationConflicts:0,protectedDrafts:0,annotationKindBlocked:0,annotationKindCapability:"unknown"});
});

it("count separates sendable, readback and conflict; excludes retired and foreign destination; unverified mirror cannot send",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const db=getDatabase();
  const id=await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  await updateScopedAnnotationNote(permit,"p",id,fields.timestamp,"actually changed on mobile",await scopedVersion(permit,id));
  await settleAnnotationOps(dest,{ack:[op.op_id],conflicts:[]},[op]);
  await applyAnnotationPage(dest,[{...change(op,5),fields:{...fields,note:"actually changed on desktop",timestamp:11}}],"5",true);
  await saveScopedAnnotation(permit,{...fields,note:"active sendable"},null);
  const other=novelDraftDestination({...permit.connection,instanceId:"instance-b",deviceId:"device-b",tlsFingerprint:"d".repeat(64)})!;
  // Both private rows must remain stored; only the exact current visible scope counts.
  await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,dirty) VALUES(?,?,?,?,?,?,1)",
    [other,"old-source","p","c",0,JSON.stringify(fields)]);
  await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,dirty) VALUES(?,?,?,?,?,?,1)",
    [dest,"retired-source","p","retired",0,JSON.stringify({...fields,chapterId:"retired"})]);
  // Conflicts with a retained ACK belong only to the conflict bucket; old/retired
  // conflicts remain recoverable without appearing in the current activity count.
  await db.runAsync("UPDATE novel_annotations SET conflict_json='{}',awaiting_pull=1 WHERE id IN ('old-source','retired-source')");
  const activeId=await saveScopedAnnotation(permit,{...fields,note:"active awaiting readback"},null);
  const frozen=await buildAnnotationOps(dest);
  const waiting=frozen.find(x=>x.id===activeId)!;
  await settleAnnotationOps(dest,{ack:[waiting.op_id],conflicts:[]},[waiting]);
  expect(await countCurrentAnnotationSyncWork()).toEqual({verified:true,sendable:1,awaitingReadback:1,conflicts:1,blockedKind:0,kindCapability:"unknown"});
  expect(await countPendingSyncWork()).toEqual({pendingOps:1,annotationSendable:1,annotationReadbackPending:1,annotationVerified:true,annotationConflicts:1,protectedDrafts:0,annotationKindBlocked:0,annotationKindCapability:"unknown"});
  expect(await countPendingSyncOps()).toBe(1);
  expect((await buildAnnotationOps(dest)).map(x=>x.id)).not.toContain(id);
  const before=await db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id");
  await setSetting(NOVEL_MIRROR_DESTINATION_KEY,other);
  await expect(readReaderAnnotations({},permit)).rejects.toThrow("Annotation source changed");
  expect(await countCurrentAnnotationSyncWork()).toEqual({verified:false,sendable:0,awaitingReadback:0,conflicts:0,blockedKind:0,kindCapability:"unknown"});
  expect(await countPendingSyncOps()).toBe(0);
  expect(await db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id")).toEqual(before);
});

it("remaining annotation work survives the wire batch limit and readback",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  for(let i=0;i<51;i++) await saveScopedAnnotation(permit,{...fields,note:"batch "+i},null);
  expect(await countPendingSyncOps()).toBe(51);
  const ops=await buildAnnotationOps(dest);
  expect(ops).toHaveLength(50);
  await settleAnnotationOps(dest,{ack:ops.map(op=>op.op_id),conflicts:[]},ops);
  expect(await countPendingSyncWork()).toEqual({pendingOps:1,annotationSendable:1,annotationReadbackPending:50,annotationVerified:true,annotationConflicts:0,protectedDrafts:0,annotationKindBlocked:0,annotationKindCapability:"unknown"});
  await applyAnnotationPage(dest,ops.map((op,i)=>change(op,i+5)),"54",true);
  expect(await countPendingSyncOps()).toBe(1);
  expect((await buildAnnotationOps(dest))).toHaveLength(1);
});

it("in-flight aggregate rejects stale source after pairing change, including same destination",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  await saveScopedAnnotation(permit,fields,null);
  const old=connectionSignal();
  type Close={closeAsync():Promise<void>};
  const proto=Object.getPrototypeOf(getDatabase()) as Close;
  const realClose=proto.closeAsync;
  let entered!:()=>void,release!:()=>void,armed=true;
  const reached=new Promise<void>(done=>{entered=done;});
  const wait=new Promise<void>(done=>{release=done;});
  const spy=vi.spyOn(proto,"closeAsync").mockImplementation(async function(this:Close){
    await realClose.call(this);
    if(armed){armed=false;entered();await wait;}
  });
  try{
    const pending=countCurrentAnnotationSyncWork(old);
    const rejected=expect(pending).rejects.toMatchObject({code:"cancelled"});
    await reached;
    const { pairingId: _pairingId, lastSeenAt: _lastSeenAt, ...meta } = permit.connection;
    // Same destination re-pair leaves already mirrored rows intact; do not
    // re-pull identical revisions through a fixture expecting two new rows.
    const changePair=saveConnection({token:"a".repeat(64),meta});
    // saveConnection invalidates synchronously at enqueue, before awaiting old read.
    expect(old.aborted).toBe(true);
    release();
    await rejected;
    await changePair;
    expect(await countCurrentAnnotationSyncWork()).toMatchObject({verified:true,sendable:1});
  }finally{release();spy.mockRestore();}
});

it("capability only positive advert; old responses missing",()=>{
  expect(parsePullResult({cursor:"",changes:[]}).supportedEntities).toBeUndefined();
  expect(parsePullResult({cursor:"",changes:[],supportedEntities:["novel_annotation"]}).supportedEntities).toEqual(["novel_annotation"]);
});
it("frozen retry, subsequent edit, exact ACK, true revision and delete",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [first]=await buildAnnotationOps(dest);
  expect(first.id).toBe(id);
  await saveScopedAnnotation(permit,{...fields,note:"新",timestamp:11},{id,timestamp:10,versionToken:await scopedVersion(permit,id)});
  expect(await buildAnnotationOps(dest)).toEqual([first]);
  await settleAnnotationOps(dest,{ack:[first.op_id],conflicts:[]},[first]);
  expect(await buildAnnotationOps(dest)).toEqual([]);
  await applyAnnotationPage(dest,[change(first,5)],"5",true);
  const [second]=await buildAnnotationOps(dest);
  expect(second.base_rev).toBe(5);expect(second.op_id).not.toBe(first.op_id);expect(second.patch.note).toBe("新");
  await settleAnnotationOps(dest,{ack:[second.op_id],conflicts:[]},[second]);
  await applyAnnotationPage(dest,[change(second,6)],"6",true);
  await deleteScopedAnnotation(permit,"p",id,11,await scopedVersion(permit,id));
  const [third]=await buildAnnotationOps(dest);
  expect(third.deleted).toBe(true);expect(third.base_rev).toBe(6);expect(third.patch.note).toBe("新");
  await settleAnnotationOps(dest,{ack:[third.op_id],conflicts:[]},[third]);
  await applyAnnotationPage(dest,[change(third,7)],"7",true);
  expect(await listScopedAnnotations(dest)).toEqual([]);
  expect(await buildAnnotationOps(dest)).toEqual([]);
});
it("stale pair blocked, old records isolated, cursor transaction rolls back",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  await expect(applyAnnotationPage(dest,[change(op,3),{...change(op,4),id:"invalid"}],"4",true)).rejects.toThrow();
  expect(await annotationCursor(dest)).toBe("");
  expect((await listScopedAnnotations(dest))[0].server_rev).toBe(0);
  const b={...permit.connection,instanceId:"b",deviceId:"dev-b",tlsFingerprint:"d".repeat(64)};
  await saveConnection({token:"c".repeat(64),meta:b});
  await expect(saveScopedAnnotation(permit,fields,null)).rejects.toThrow();
  expect(await listScopedAnnotations(novelDraftDestination(b)!)).toEqual([]);
  expect(await listScopedAnnotations(dest)).toHaveLength(1);
  expect(await getDatabase().getFirstAsync("SELECT content FROM novel_chapters WHERE id='c'")).toBeNull();
});

it("same-timestamp remote revision invalidates saved-panel tokens for edit, note-only and delete",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id="00000000-0000-4000-8000-000000000905";
  const seed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[seed],"5",true);
  const initial=await scopedVersion(permit,id);
  // Desktop or restore keeps the authored timestamp, but the actual row changes.
  await applyAnnotationPage(dest,[{...seed,rev:6,fields:{...fields,note:"新电脑批注"},updated_at:11}],"6",true);
  const before=await listScopedAnnotations(dest);
  const current=await scopedVersion(permit,id);
  expect(current).not.toBe(initial);
  expect(JSON.parse(before[0].local_json).timestamp).toBe(fields.timestamp);
  await expect(saveScopedAnnotation(permit,{...fields,note:"旧窗口",timestamp:11},{id,timestamp:10,versionToken:initial})).rejects.toThrow();
  await expect(updateScopedAnnotationNote(permit,"p",id,10,"旧想法",initial)).rejects.toThrow();
  await expect(deleteScopedAnnotation(permit,"p",id,10,initial)).rejects.toThrow();
  // Optional/undefined no longer authorizes a scoped edit, even from old UI.
  await expect(updateScopedAnnotationNote(permit,"p",id,10,"缺少证明",undefined as never)).rejects.toThrow();
  expect(await listScopedAnnotations(dest)).toEqual(before);
  expect(await buildAnnotationOps(dest)).toEqual([]);
  const visible=normalizeNovelAnnotations(await readReaderAnnotations({},permit),undefined,true);
  const [entry]=listNovelBookAnnotations(visible,"p",[{id:"c",title:"章"}],{c:{title:"章",paragraphs:[fields.excerpt]}});
  expect(entry.scopedRecordVersion).toBe(current);
  await updateScopedAnnotationNote(permit,"p",id,10,"人工核对新版本后编辑",entry.scopedRecordVersion!);
  expect((await buildAnnotationOps(dest))[0]).toMatchObject({id,base_rev:6,patch:{note:"人工核对新版本后编辑"}});
});

it("same paragraph IDs remain distinct; conflict choice is CAS and archives both exact snapshots",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const first=await saveScopedAnnotation(permit,fields,null);
  const second=await saveScopedAnnotation(permit,{...fields,note:"第二条"},null);
  expect(first).not.toBe(second);
  await updateScopedAnnotationNote(permit,"p",second,10,"第二条修改",await scopedVersion(permit,second));
  const rows=await listScopedAnnotations(dest);
  expect(JSON.parse(rows.find(r=>r.id===first)!.local_json).note).toBe("想法");
  const [op]= (await buildAnnotationOps(dest)).filter(o=>o.id===first);
  const remote={...change(op,5),fields:{...fields,note:"电脑修改",timestamp:12}};
  await settleAnnotationOps(dest,{ack:[],conflicts:[{op_id:op.op_id,reason:"revision_mismatch",server_record:remote}]},[op]);
  const read=async()=> (await readReaderAnnotations({},permit)).p.c[`0|${first}`];
  const old=(await read()).conflict!;
  expect(old.remote?.note).toBe("电脑修改");
  await applyAnnotationPage(dest,[{...remote,rev:6,fields:{...fields,note:"电脑新修改",timestamp:13}}],"6",true);
  await expect(resolveScopedAnnotation(permit,"p",first,old.token,"local")).rejects.toThrow();
  const current=(await read()).conflict!;
  await resolveScopedAnnotation(permit,"p",first,current.token,"local");
  const [retry]=(await buildAnnotationOps(dest)).filter(o=>o.id===first);
  expect(retry.base_rev).toBe(6);
  expect(retry.op_id).not.toBe(op.op_id);
  expect(retry.patch.note).toBe("想法");
  const archive=await getDatabase().getFirstAsync<{local_json:string;server_json:string;pending_json:string}>("SELECT local_json,server_json,pending_json FROM novel_annotation_resolutions WHERE annotation_id=?",[first]);
  expect(JSON.parse(archive!.local_json).note).toBe("想法");
  expect(JSON.parse(archive!.server_json).note).toBe("电脑新修改");
  expect(JSON.parse(archive!.pending_json).op_id).toBe(op.op_id);
});
it("remote tombstone cannot resurrect same UUID; explicit local choice creates distinct UUID",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  await settleAnnotationOps(dest,{ack:[],conflicts:[{op_id:op.op_id,reason:"deleted_on_server",server_record:{...change(op,4),deleted:true}}]},[op]);
  const conflict=(await readReaderAnnotations({},permit)).p.c[`0|${id}`].conflict!;
  expect(conflict.remote?.deleted).toBe(true);
  await resolveScopedAnnotation(permit,"p",id,conflict.token,"local");
  const [fresh]=await buildAnnotationOps(dest);
  expect(fresh.id).not.toBe(id);expect(fresh.base_rev).toBe(0);
  expect(await getDatabase().getFirstAsync("SELECT local_deleted,server_deleted FROM novel_annotations WHERE id=?",[id])).toEqual({local_deleted:1,server_deleted:1});
});
it("unknown remote and source switch never authorize resolution; known remote can be adopted",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  await settleAnnotationOps(dest,{ack:[],conflicts:[{op_id:op.op_id,reason:"permission_denied",server_record:null}]},[op]);
  const read=async()=> (await readReaderAnnotations({},permit)).p.c[`0|${id}`].conflict!;
  expect((await read()).remote).toBeNull();
  await expect(resolveScopedAnnotation(permit,"p",id,(await read()).token,"remote")).rejects.toThrow();
  await applyAnnotationPage(dest,[{...change(op,7),fields:{...fields,note:"电脑确认",timestamp:14}}],"7",true);
  const proof=await read();
  await resolveScopedAnnotation(permit,"p",id,proof.token,"remote");
  const [row]=await listScopedAnnotations(dest);
  expect(JSON.parse(row.local_json).note).toBe("电脑确认");expect(row.dirty).toBe(0);
  const b={...permit.connection,instanceId:"other",deviceId:"dev-b",tlsFingerprint:"d".repeat(64)};
  await saveConnection({token:"c".repeat(64),meta:b});
  await expect(resolveScopedAnnotation(permit,"p",id,proof.token,"local")).rejects.toThrow();
});
it("retired chapter recovery preserves original ID and freezes unsent delivery; other active chapter continues",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const retired=await saveScopedAnnotation(permit,fields,null);
  const [sent]=await buildAnnotationOps(dest);
  await getDatabase().runAsync("UPDATE novel_chapters SET deleted_at=99 WHERE id='c'");
  await getDatabase().runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('other','p','其他章','其他正文',1,1)");
  const active=await saveScopedAnnotation(permit,{...fields,chapterId:"other"},null);
  const current=await readReaderAnnotations({},permit);
  expect(current.p.c).toBeUndefined();
  expect(current.p.other[`0|${active}`].id).toBe(active);
  const ops=await buildAnnotationOps(dest);
  expect(ops.map(o=>o.id)).toEqual([active]);
  const before=await getDatabase().getAllAsync("SELECT * FROM novel_annotations ORDER BY id");
  const page=await readAnnotationRecovery(permit,"p",20);
  expect(page.entries).toHaveLength(1);
  expect(page.entries[0]).toMatchObject({annotationId:retired,kind:"retired",local:{chapterId:"c"},pending:{opId:sent.op_id,baseRev:0}});
  const backup=formatAnnotationRecoveryText(page.entries[0],page.sourceName);
  expect(backup).toContain("原章节 ID：c");expect(backup).toContain(sent.op_id);
  expect(backup).not.toContain("原章节 ID：other");
  expect(await getDatabase().getAllAsync("SELECT * FROM novel_annotations ORDER BY id")).toEqual(before);
  expect(await readAnnotationRecovery(permit,"unrelated")).toMatchObject({entries:[]});
});
it("archive recovery is exact source, project and history choice; read and backup never resend",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  const remote={...change(op,5),fields:{...fields,note:"电脑版本",timestamp:11}};
  await settleAnnotationOps(dest,{ack:[],conflicts:[{op_id:op.op_id,reason:"revision_mismatch",server_record:remote}]},[op]);
  const proof=(await readReaderAnnotations({},permit)).p.c[`0|${id}`].conflict!;
  await resolveScopedAnnotation(permit,"p",id,proof.token,"remote");
  const page=await readAnnotationRecovery(permit,"p");
  expect(page.entries).toMatchObject([{kind:"resolution",annotationId:id,resolution:"remote",local:{note:"想法"},server:{note:"电脑版本"},pending:{opId:op.op_id}}]);
  expect(await buildAnnotationOps(dest)).toEqual([]);
  expect(formatAnnotationRecoveryText(page.entries[0],page.sourceName)).toContain("电脑版本");
  const b={...permit.connection,instanceId:"other",deviceId:"dev-b",tlsFingerprint:"d".repeat(64)};
  await saveConnection({token:"c".repeat(64),meta:b});
  await expect(readAnnotationRecovery(permit,"p")).rejects.toThrow();
  const newPermit=await (await import("../novelProgress")).captureNovelProgressPermit();
  expect(newPermit).not.toBeNull();
  expect((await readAnnotationRecovery(newPermit!,"p")).entries).toEqual([]);
});
it("lost ACK then remote edit without local successor settles automatically",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [sent]=await buildAnnotationOps(dest);
  const remote={...change(sent,8),fields:{...fields,note:"other device",timestamp:17}};
  await applyAnnotationPage(dest,[remote],"8",true);
  const [unacked]=await listScopedAnnotations(dest);
  expect(JSON.parse(unacked.local_json).note).toBe(fields.note);
  expect(unacked.conflict_json).toBeNull();
  expect(await buildAnnotationOps(dest)).toEqual([sent]);
  const visible=await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  const [row]=await listScopedAnnotations(dest);
  expect(row.id).toBe(id);
  expect(JSON.parse(row.local_json).note).toBe("other device");
  expect(row).toMatchObject({server_rev:8,dirty:0,pending_json:null,awaiting_pull:0,conflict_json:null});
  expect(visible).toBe(1);
  expect(await buildAnnotationOps(dest)).toEqual([]);
});
it("ACK before later tombstone settles automatically if local snapshot was unchanged",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [sent]=await buildAnnotationOps(dest);
  await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  const [awaiting]=await listScopedAnnotations(dest);
  expect(awaiting.awaiting_pull).toBe(1);
  const remote={...change(sent,9),deleted:true,fields:{...fields,note:"remote final",timestamp:18}};
  expect(await applyAnnotationPage(dest,[remote],"9",true)).toBe(1);
  expect(await listScopedAnnotations(dest)).toEqual([]);
  const row=await getDatabase().getFirstAsync<{local_deleted:number;server_deleted:number;dirty:number;pending_json:string|null;conflict_json:string|null}>("SELECT local_deleted,server_deleted,dirty,pending_json,conflict_json FROM novel_annotations WHERE destination=? AND id=?",[dest,id]);
  expect(row).toEqual({local_deleted:1,server_deleted:1,dirty:0,pending_json:null,conflict_json:null});
  expect(await buildAnnotationOps(dest)).toEqual([]);
  expect(await applyAnnotationPage(dest,[remote],"9",true)).toBe(0);
});
it("actual local successor competing with a remote change after exact ACK stays a conflict",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [sent]=await buildAnnotationOps(dest);
  await updateScopedAnnotationNote(permit,"p",id,fields.timestamp,"local successor",await scopedVersion(permit,id));
  await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  await applyAnnotationPage(dest,[{...change(sent,8),fields:{...fields,note:"remote different",timestamp:17}}],"8",true);
  const [row]=await listScopedAnnotations(dest);
  expect(JSON.parse(row.local_json).note).toBe("local successor");
  expect(JSON.parse(row.server_json!).note).toBe("remote different");
  expect(JSON.parse(row.pending_json!)).toEqual(sent);
  expect(row.conflict_json).not.toBeNull();
  expect(await buildAnnotationOps(dest)).toEqual([]);
});
it("exact remote frozen payload after ACK retains successor for a new CAS operation",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [sent]=await buildAnnotationOps(dest);
  await updateScopedAnnotationNote(permit,"p",id,fields.timestamp,"local successor",await scopedVersion(permit,id));
  await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  await applyAnnotationPage(dest,[change(sent,8)],"8",true);
  const [next]=await buildAnnotationOps(dest);
  expect(next.id).toBe(id);expect(next.base_rev).toBe(8);expect(next.op_id).not.toBe(sent.op_id);
  expect(next.patch.note).toBe("local successor");
});

it("unsent dirty edit survives an identical restored server snapshot and rebases automatically",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id="00000000-0000-4000-8000-000000000901";
  const seed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[seed],"5",true);
  await updateScopedAnnotationNote(permit,"p",id,10,"local edit",await scopedVersion(permit,id));
  const [before]=await listScopedAnnotations(dest);
  expect(before).toMatchObject({dirty:1,pending_json:null,server_rev:5,conflict_json:null});
  await applyAnnotationPage(dest,[{...seed,rev:15,updated_at:30}],"15",true);
  const [row]=await listScopedAnnotations(dest);
  expect(row).toMatchObject({dirty:1,pending_json:null,server_rev:15,conflict_json:null,local_json:before.local_json,server_json:before.server_json});
  expect(await annotationCursor(dest)).toBe("15");
  const [op]=await buildAnnotationOps(dest);
  expect(op).toMatchObject({id,base_rev:15,deleted:false,patch:{note:"local edit"}});
});

it("unsent local deletion remains dirty across identical server rebase; tombstone actually changes baseline",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id="00000000-0000-4000-8000-000000000902";
  const seed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[seed],"5",true);
  await deleteScopedAnnotation(permit,"p",id,10,await scopedVersion(permit,id));
  await applyAnnotationPage(dest,[{...seed,rev:15,updated_at:30}],"15",true);
  const sql="SELECT dirty,local_deleted,server_deleted,server_rev,pending_json,conflict_json FROM novel_annotations WHERE destination=? AND id=?";
  expect(await getDatabase().getFirstAsync(sql,[dest,id])).toEqual({dirty:1,local_deleted:1,server_deleted:0,server_rev:15,pending_json:null,conflict_json:null});
  await applyAnnotationPage(dest,[{...seed,rev:16,deleted:true}],"16",true);
  const row=await getDatabase().getFirstAsync<{dirty:number;local_deleted:number;server_deleted:number;server_rev:number;pending_json:string|null;conflict_json:string|null}>(sql,[dest,id]);
  expect(row).toMatchObject({dirty:1,local_deleted:1,server_deleted:1,server_rev:16,pending_json:null});
  expect(row!.conflict_json).not.toBeNull();
  expect(await buildAnnotationOps(dest)).toEqual([]);
});

it("revision advance with real field difference or unproven prior server snapshot never silently rebases",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id="00000000-0000-4000-8000-000000000903";
  const seed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[seed],"5",true);
  await updateScopedAnnotationNote(permit,"p",id,10,"local edit",await scopedVersion(permit,id));
  const newId=await saveScopedAnnotation(permit,fields,null);
  await applyAnnotationPage(dest,[{...seed,rev:15,fields:{...fields,timestamp:11}},{...seed,id:newId,rev:16}],"16",true);
  const result=await listScopedAnnotations(dest);
  expect(result).toHaveLength(2);
  for(const row of result){expect(row.dirty).toBe(1);expect(row.conflict_json).not.toBeNull()}
  expect(JSON.parse(result.find(r=>r.id===id)!.local_json).note).toBe("local edit");
  expect(await buildAnnotationOps(dest)).toEqual([]);
});

it("frozen operation after rebase stays exact until explicit server result; no silent retry with new base",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id="00000000-0000-4000-8000-000000000904";
  const seed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[seed],"5",true);
  await updateScopedAnnotationNote(permit,"p",id,10,"local edit",await scopedVersion(permit,id));
  const [frozen]=await buildAnnotationOps(dest);
  await applyAnnotationPage(dest,[{...seed,rev:15,updated_at:30}],"15",true);
  expect(await buildAnnotationOps(dest)).toEqual([frozen]);
  // Rust emits stale_revision; the existing wire parser classifies it by actual rev mismatch.
  const response=parsePushResult({ack:[],conflicts:[{op_id:frozen.op_id,reason:"stale_revision",server_record:{...seed,rev:15,updated_at:30}}]},[frozen]);
  expect(response.conflicts[0].reason).toBe("revision_mismatch");
  await settleAnnotationOps(dest,response,[frozen]);
  const [row]=await listScopedAnnotations(dest);
  expect(row).toMatchObject({dirty:1,server_rev:15,pending_json:JSON.stringify(frozen)});
  expect(row.conflict_json).not.toBeNull();
  expect(await buildAnnotationOps(dest)).toEqual([]);
});


it("global local annotation archive becomes reachable when a whole project retires; no active entries or guessed source",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const first=await saveScopedAnnotation(permit,fields,null);
  const second=await saveScopedAnnotation(permit,{...fields,note:"recent private",timestamp:11},null);
  expect((await listLocalAnnotationArchive()).groups).toEqual([]);
  await getDatabase().runAsync("UPDATE novel_projects SET deleted_at=99 WHERE id='p'");
  const before=await getDatabase().getAllAsync("SELECT * FROM novel_annotations ORDER BY id");
  const catalog=await listLocalAnnotationArchive();
  expect(catalog.groups).toEqual([{destination:dest,projectId:"p",sourceKind:"current-mirror",count:2,latestAt:11}]);
  expect(JSON.stringify(catalog.groups)).not.toContain("recent private");
  const scope={destination:dest,projectId:"p",sourceSignal:catalog.sourceSignal};
  const page=await readLocalAnnotationArchivePage(scope,1);
  expect(page.hasMore).toBe(true);
  expect(page.nextOffset).toBe(1);
  expect(page.entries).toHaveLength(1);
  expect(await readLocalAnnotationArchivePage(scope,1,page.nextOffset!)).toMatchObject({hasMore:false,nextOffset:null,entries:[{annotationId:first}]});
  await expect(readLocalAnnotationArchivePage(scope,501)).rejects.toThrow();
  await expect(readLocalAnnotationArchivePage(scope,20,-1)).rejects.toThrow();
  expect(page.entries[0]).toMatchObject({annotationId:second,chapterId:"c",kind:"retired",state:"pending"});
  expect(JSON.stringify(page.entries)).not.toContain("recent private");
  const entry=await readLocalAnnotationArchiveEntry({...scope,key:page.entries[0].key,versionToken:page.entries[0].versionToken});
  expect(entry).toMatchObject({status:"ready",entry:{annotationId:second,local:{note:"recent private"}},exportText:expect.stringContaining("原始本机来源")});
  expect(entry.status==="ready" && entry.exportText).not.toContain(first);
  expect(await getDatabase().getAllAsync("SELECT * FROM novel_annotations ORDER BY id")).toEqual(before);
  expect(await buildAnnotationOps(dest)).toEqual([]);
});

it("old A archive is separate from current B with same project/chapter ids and cannot be rebound",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const a=novelDraftDestination(permit.connection)!;
  const oldId=await saveScopedAnnotation(permit,{...fields,note:"old A"},null);
  const [frozen]=await buildAnnotationOps(a);
  const oldLease=(await listLocalAnnotationArchive()).sourceSignal;
  const bMeta={...permit.connection,instanceId:"B",deviceId:"device-b",tlsFingerprint:"d".repeat(64)};
  await saveConnection({token:"c".repeat(64),meta:bMeta});
  const b=novelDraftDestination(bMeta)!;
  const {applyPullChanges}=await import("../sync");
  await applyPullChanges([
    {entity:"novel_project",id:"p",rev:1,deleted:false,updated_at:1,fields:{name:"B",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"c",rev:2,deleted:false,updated_at:1,fields:{projectId:"p",title:"B章",content:"B only",wordCount:6,sortOrder:0,createdAt:1,updatedAt:1}},
  ]);
  const bPermit=(await (await import("../novelProgress")).captureNovelProgressPermit())!;
  const newId=await saveScopedAnnotation(bPermit,{...fields,note:"new B"},null);
  await expect(readLocalAnnotationArchivePage({destination:a,projectId:"p",sourceSignal:oldLease})).rejects.toThrow();
  const catalog=await listLocalAnnotationArchive();
  expect(catalog.groups).toMatchObject([{destination:a,projectId:"p",sourceKind:"historical-source",count:1}]);
  const scope={destination:a,projectId:"p",sourceSignal:catalog.sourceSignal};
  const page=await readLocalAnnotationArchivePage(scope);
  expect(page.entries).toMatchObject([{annotationId:oldId,key:"retired:"+oldId}]);
  const item=page.entries[0],selection={...scope,key:item.key,versionToken:item.versionToken};
  const result=await readLocalAnnotationArchiveEntry(selection);
  expect(result).toMatchObject({status:"ready",entry:{local:{note:"old A"},pending:{opId:frozen.op_id,baseRev:frozen.base_rev}}});
  if(result.status!=="ready")throw Error("missing old annotation");
  expect(result.exportText).toContain(a);expect(result.exportText).not.toContain("当前配对来源");expect(result.exportText).not.toContain("new B");
  expect(await readLocalAnnotationArchiveEntry({...selection,destination:b})).toEqual({status:"missing"});
  expect(await readLocalAnnotationArchiveEntry({...selection,projectId:"unrelated"})).toEqual({status:"missing"});
  await expect(readLocalAnnotationArchivePage({...scope,destination:b})).rejects.toThrow();
  expect(await buildAnnotationOps(a)).toEqual([]);
  expect((await buildAnnotationOps(b)).map(op=>op.id)).toEqual([newId]);
  expect((await readReaderAnnotations({},bPermit)).p.c).not.toHaveProperty("0|"+oldId);
});

it("unpaired local archive keeps exact conflict resolution and rejects stale snapshot or source generation",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const [op]=await buildAnnotationOps(dest);
  await settleAnnotationOps(dest,{ack:[],conflicts:[{op_id:op.op_id,reason:"revision_mismatch",server_record:{...change(op,5),fields:{...fields,note:"remote",timestamp:11}}}]},[op]);
  const proof=(await readReaderAnnotations({},permit)).p.c[`0|${id}`].conflict!;
  await resolveScopedAnnotation(permit,"p",id,proof.token,"remote");
  const oldCatalog=await listLocalAnnotationArchive();
  const oldScope={destination:dest,projectId:"p",sourceSignal:oldCatalog.sourceSignal};
  const original=(await readLocalAnnotationArchivePage(oldScope)).entries[0];
  expect(original.kind).toBe("resolution");
  const connection=await import("../syncConnection");
  expect((await connection.unpairConnection(permit.connection)).reset).toBe(true);
  await expect(readLocalAnnotationArchiveEntry({...oldScope,key:original.key,versionToken:original.versionToken})).rejects.toThrow();
  const catalog=await listLocalAnnotationArchive();
  expect(catalog.groups).toMatchObject([{destination:dest,projectId:"p",sourceKind:"historical-source",count:2}]);
  const scope={destination:dest,projectId:"p",sourceSignal:catalog.sourceSignal};
  const page=await readLocalAnnotationArchivePage(scope);
  const resolution=page.entries.find(entry=>entry.kind==="resolution")!;
  const selection={...scope,key:resolution.key,versionToken:resolution.versionToken};
  const before=await getDatabase().getAllAsync("SELECT * FROM novel_annotation_resolutions");
  expect(await readLocalAnnotationArchiveEntry(selection)).toMatchObject({status:"ready",entry:{local:{note:fields.note},server:{note:"remote"},pending:{opId:op.op_id}}});
  expect(await getDatabase().getAllAsync("SELECT * FROM novel_annotation_resolutions")).toEqual(before);
  // Synthetic competing change after selection: an earlier preview must not export it.
  await getDatabase().runAsync("UPDATE novel_annotation_resolutions SET resolved_at=resolved_at+1");
  expect(await readLocalAnnotationArchiveEntry(selection)).toEqual({status:"changed"});
  expect(await connection.readToken()).toBeNull();
});

// Exercise the actual SQLite mutation before forcing a generation change. A
// valid same-destination re-pair must still cancel an old interaction before
// COMMIT; no duplicate new annotation, resurrected deletion, or stale edit.
it.each(["create","update","note","delete"] as const)("in-flight %s rolls back after SQL when pairing generation changes",async kind=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const dest=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const token=await scopedVersion(permit,id);
  const db=getDatabase();
  const snapshot=()=>db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id");
  const before=await snapshot();
  type Writer={runAsync(sql:string,params?:unknown[]):Promise<{changes:number}>};
  const proto=Object.getPrototypeOf(db) as Writer,run=proto.runAsync;
  let entered!:()=>void,release!:()=>void,armed=true,writes=0,notifications=0;
  const reached=new Promise<void>(done=>{entered=done}),hold=new Promise<void>(done=>{release=done});
  const spy=vi.spyOn(proto,"runAsync").mockImplementation(async function(this:Writer,sql,params){
    const result=await run.call(this,sql,params);
    if(armed&&/^(INSERT INTO novel_annotations\(|UPDATE novel_annotations SET (?:local_json|local_deleted)=)/.test(sql)){
      armed=false;writes=result.changes;entered();await hold;
    }
    return result;
  });
  const stop=subscribeLocalChange(()=>{notifications++});
  const operation=kind==="create"?saveScopedAnnotation(permit,{...fields,note:"new"},null):
    kind==="update"?saveScopedAnnotation(permit,{...fields,note:"replacement",timestamp:11},{id,timestamp:10,versionToken:token}):
    kind==="note"?updateScopedAnnotationNote(permit,"p",id,10,"replacement",token):
    deleteScopedAnnotation(permit,"p",id,10,token);
  const outcome=operation.then(value=>({value}),error=>({error}));
  try{
    await reached;
    const {pairingId:_pairingId,lastSeenAt:_lastSeenAt,...meta}=permit.connection;
    const pairing=saveConnection({token:"a".repeat(64),meta});
    try{expect(writes).toBe(1);expect(permit.signal.aborted).toBe(true)}
    finally{release();await pairing;}
    expect(await outcome).toMatchObject({error:{code:"cancelled"}});
    expect(await snapshot()).toEqual(before);
    expect(await listScopedAnnotations(dest)).toHaveLength(1);
    expect(notifications).toBe(0);
  }finally{release();await outcome;stop();spy.mockRestore()}
});

it("same-source recovery keeps readable retired/resolution history when one known record and another unknown project record are malformed",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const destination=novelDraftDestination(permit.connection)!,db=getDatabase();
  await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('old','p','已退役章','旧正文',1,1)");
  const retiredGood=await saveScopedAnnotation(permit,{...fields,chapterId:"old",note:"recover this",timestamp:12},null);
  const retiredBroken=await saveScopedAnnotation(permit,{...fields,chapterId:"old",note:"opaque",timestamp:13},null);
  const resolvedGood=await saveScopedAnnotation(permit,{...fields,note:"conflict history"},null);
  const resolvedUnknown=await saveScopedAnnotation(permit,{...fields,note:"unknown original project"},null);
  const operations=await buildAnnotationOps(destination);
  for(const id of [resolvedGood,resolvedUnknown]){
    const op=operations.find(candidate=>candidate.id===id)!;
    await settleAnnotationOps(destination,{ack:[],conflicts:[{op_id:op.op_id,reason:"revision_mismatch",server_record:{...change(op,5),fields:{...fields,note:"desktop",timestamp:11}}}]},[op]);
    const proof=(await readReaderAnnotations({},permit)).p.c[`0|${id}`].conflict!;
    await resolveScopedAnnotation(permit,"p",id,proof.token,"remote");
  }
  await db.runAsync("UPDATE novel_chapters SET deleted_at=99 WHERE id='old'");
  // Simulate pre-existing damaged local storage, not a live mutation by recovery.
  await db.runAsync("UPDATE novel_annotations SET local_json=? WHERE destination=? AND id=?",["{broken-retired",destination,retiredBroken]);
  await db.runAsync("UPDATE novel_annotation_resolutions SET local_json=? WHERE destination=? AND annotation_id=?",["{unknown-project",destination,resolvedUnknown]);
  const snapshot=async()=>({annotations:await db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id"),resolutions:await db.getAllAsync("SELECT * FROM novel_annotation_resolutions ORDER BY resolution_id")});
  const before=await snapshot();
  const page=await readAnnotationRecovery(permit,"p");
  expect(page.entries.map(entry=>entry.annotationId).sort()).toEqual([retiredGood,resolvedGood].sort());
  expect(page).toMatchObject({unreadableCount:1,unknownProjectCount:1,hasMore:false});
  expect(page.entries.some(entry=>entry.pending&&entry.annotationId===retiredGood)).toBe(true);
  expect(await readAnnotationRecovery(permit,"unrelated")).toMatchObject({entries:[],unreadableCount:0,unknownProjectCount:1});
  expect(await readAnnotationRecovery(permit,"p",1)).toMatchObject({entries:[{annotationId:resolvedGood}],unreadableCount:0,unknownProjectCount:1,hasMore:true});
  const archive=await listLocalAnnotationArchive();
  expect(archive.unreadableGroups).toBe(1); // cannot assign the malformed resolution to any project
  expect(archive.groups).toEqual([{destination,projectId:"p",sourceKind:"current-mirror",count:3,latestAt:expect.any(Number)}]);
  expect(await snapshot()).toEqual(before);
  expect(await buildAnnotationOps(destination)).toEqual([]);
});

it("explicit Reader project read isolates foreign damaged payloads without guessing project/chapter from JSON",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const destination=novelDraftDestination(permit.connection)!,db=getDatabase();
  const {applyPullChanges}=await import("../sync");
  await applyPullChanges([
    {entity:"novel_project",id:"q",rev:3,deleted:false,updated_at:1,fields:{name:"Other",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"cq",rev:4,deleted:false,updated_at:1,fields:{projectId:"q",title:"Other chapter",content:"Other",wordCount:5,sortOrder:0,createdAt:1,updatedAt:1}},
    {entity:"novel_project",id:"empty",rev:5,deleted:false,updated_at:1,fields:{name:"Empty",status:"active",createdAt:1,updatedAt:1}},
  ]);
  const first=await saveScopedAnnotation(permit,{...fields,note:"current manuscript note"},null);
  const other=await saveScopedAnnotation(permit,{...fields,projectId:"q",chapterId:"cq",note:"other manuscript note"},null);
  const legacy={p:{c:{0:{excerpt:"old local only",note:"",savedAt:1}}},q:{cq:{0:{excerpt:"other local only",note:"",savedAt:1}}}};
  const snapshot=()=>db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id");
  await db.runAsync("UPDATE novel_annotations SET local_json=? WHERE destination=? AND id=?",["{broken-other",destination,other]);
  let before=await snapshot();
  const current=await readReaderAnnotations(legacy,permit,"p");
  expect(Object.keys(current)).toEqual(["p"]);
  expect(current.p.c).toMatchObject({0:{excerpt:"old local only"},["0|"+first]:{note:"current manuscript note"}});
  await expect(readReaderAnnotations(legacy,permit,"q")).rejects.toThrow();
  await expect(readReaderAnnotations(legacy,permit)).rejects.toThrow(); // old full read is explicit
  expect(await readReaderAnnotations(legacy,permit,"empty")).toEqual({});
  await expect(readReaderAnnotations(legacy,permit,"unknown")).rejects.toThrow("Annotation project unavailable");
  expect(await readReaderAnnotations(legacy,null,"p")).toEqual({p:legacy.p});
  expect(await snapshot()).toEqual(before);
  // Even well-formed payload with another project's ids must never make that
  // other record visible under p. The row's verified relational scope wins.
  await db.runAsync("UPDATE novel_annotations SET local_json=? WHERE destination=? AND id=?",[JSON.stringify({...fields,note:"wrong claimed owner"}),destination,other]);
  before=await snapshot();
  expect(await readReaderAnnotations({},permit,"p")).toEqual({p:{c:{["0|"+first]:expect.objectContaining({note:"current manuscript note"})}}});
  await expect(readReaderAnnotations({},permit,"q")).rejects.toThrow("Invalid stored annotation identity");
  expect(await snapshot()).toEqual(before);
  // Conversely a damaged current-project payload is not a fake empty book.
  await db.runAsync("UPDATE novel_annotations SET local_json=? WHERE destination=? AND id=?",["{broken-current",destination,first]);
  before=await snapshot();
  await expect(readReaderAnnotations({},permit,"p")).rejects.toThrow();
  expect(await snapshot()).toEqual(before);
});

it("project-scoped annotation reads reject stale pairing and cannot reuse old A rows in same-id B project",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c");
  const a=novelDraftDestination(permit.connection)!;
  const id=await saveScopedAnnotation(permit,fields,null);
  const meta={...permit.connection,instanceId:"B",deviceId:"device-b",tlsFingerprint:"d".repeat(64)};
  await saveConnection({token:"c".repeat(64),meta});
  await expect(readReaderAnnotations({},permit,"p")).rejects.toThrow();
  const {applyPullChanges}=await import("../sync");
  await applyPullChanges([
    {entity:"novel_project",id:"p",rev:1,deleted:false,updated_at:1,fields:{name:"B",status:"active",createdAt:1,updatedAt:1}},
    {entity:"novel_chapter",id:"c",rev:2,deleted:false,updated_at:1,fields:{projectId:"p",title:"B chapter",content:"B",wordCount:1,sortOrder:0,createdAt:1,updatedAt:1}},
  ]);
  const bPermit=(await (await import("../novelProgress")).captureNovelProgressPermit())!;
  expect(await readReaderAnnotations({},bPermit,"p")).toEqual({});
  expect(await listScopedAnnotations(a)).toMatchObject([{id,local_json:expect.stringContaining(fields.note)}]);
});

it.each([false,true])("inconsistent dirty=0 with actual frozen operation (ACK=%s) remains visible and unverified; cannot modify or report idle",async acknowledged=>{
  const {permit}=await openVerifiedHistorySource("p","c"),destination=novelDraftDestination(permit.connection)!,db=getDatabase();
  const id=await saveScopedAnnotation(permit,fields,null),healthy=await scopedVersion(permit,id);
  const [op]=await buildAnnotationOps(destination);
  if(acknowledged)await settleAnnotationOps(destination,{ack:[op.op_id],conflicts:[]},[op]);
  expect((await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`]).toMatchObject({syncState:"pending",scopedRecordVersion:healthy});
  // Simulate actual contradictory persisted legacy/damaged metadata, not a
  // fabricated success or real user's database. The note/excerpt are intact.
  await db.runAsync("UPDATE novel_annotations SET dirty=0 WHERE destination=? AND id=?",[destination,id]);
  const before=await db.getAllAsync("SELECT * FROM novel_annotations WHERE destination=?",[destination]);
  expect(await countCurrentAnnotationSyncWork()).toEqual({
    verified:false,sendable:0,awaitingReadback:0,conflicts:0,blockedKind:0,kindCapability:"unknown"
  });
  expect(await countPendingSyncWork()).toMatchObject({annotationVerified:false,annotationSendable:0,annotationReadbackPending:0});
  const visible=await readReaderAnnotations({},permit,"p"),entry=visible.p.c[`0|${id}`];
  expect(entry).toMatchObject({syncState:"unverified",excerpt:fields.excerpt,note:fields.note});
  expect(entry.scopedRecordVersion).toBeUndefined();
  const normalized=normalizeNovelAnnotations(visible,undefined,true);
  expect(normalized.p.c[`0|${id}`]).toMatchObject({syncState:"unverified"});
  await expect(updateScopedAnnotationNote(permit,"p",id,fields.timestamp,"new note",healthy)).rejects.toThrow("Annotation changed");
  await expect(saveScopedAnnotation(permit,{...fields,note:"another edit"},{id,timestamp:fields.timestamp,versionToken:healthy})).rejects.toThrow("Annotation changed");
  await expect(deleteScopedAnnotation(permit,"p",id,fields.timestamp,healthy)).rejects.toThrow("Annotation changed");
  expect(await buildAnnotationOps(destination)).toEqual([]); // no forced resend or mutation from diagnostic read
  expect(await db.getAllAsync("SELECT * FROM novel_annotations WHERE destination=?",[destination])).toEqual(before);
  const actualNewId=await saveScopedAnnotation(permit,{...fields,note:"unrelated valid new work"},null);
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({verified:false,sendable:1,awaitingReadback:0});
  expect((await buildAnnotationOps(destination)).map(x=>x.id)).toEqual([actualNewId]);
  expect(await db.getAllAsync("SELECT * FROM novel_annotations WHERE destination=? AND id=?",[destination,id])).toEqual(before);
});

it.each(["unsent","frozen"] as const)("revision-only remote advance refreshes Reader CAS without false conflict or frozen rewrite (%s)",async state=>{
  const {permit}=await openVerifiedHistorySource("p","c"),destination=novelDraftDestination(permit.connection)!,db=getDatabase();
  const id="3f5f8381-5989-43f7-b4bd-c7d826b75009";
  const remote:Change={entity:"novel_annotation",id,rev:5,deleted:false,updated_at:10,fields:{...fields,note:"verified desktop note"}};
  await applyAnnotationPage(destination,[remote],"5",true);
  const read=async()=> (await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`];
  const baseline=await read();
  await updateScopedAnnotationNote(permit,"p",id,baseline.savedAt,"local unsent revision",baseline.scopedRecordVersion!);
  const frozen=state==="frozen"?(await buildAnnotationOps(destination))[0]:null;
  const prior=await read(),before=await db.getFirstAsync<{pending_json:string|null;local_json:string;dirty:number;awaiting_pull:number;conflict_json:string|null}>(
    "SELECT pending_json,local_json,dirty,awaiting_pull,conflict_json FROM novel_annotations WHERE destination=? AND id=?",[destination,id]);
  const newer={...remote,rev:6,updated_at:20}; // same actual desktop fields and annotation timestamp
  expect(await applyAnnotationPage(destination,[newer],"6",true)).toBe(1);
  const observed=await read();
  expect(observed).toMatchObject({note:prior.note,savedAt:prior.savedAt,syncState:"pending"});
  expect(observed.scopedRecordVersion).not.toBe(prior.scopedRecordVersion);
  expect(await db.getFirstAsync("SELECT pending_json,local_json,dirty,awaiting_pull,conflict_json FROM novel_annotations WHERE destination=? AND id=?",[destination,id])).toEqual(before);
  expect(await applyAnnotationPage(destination,[newer],"6",true)).toBe(0);
  expect((await read()).scopedRecordVersion).toBe(observed.scopedRecordVersion);
  await expect(updateScopedAnnotationNote(permit,"p",id,prior.savedAt,"stale panel text",prior.scopedRecordVersion!)).rejects.toThrow("Annotation changed");
  await updateScopedAnnotationNote(permit,"p",id,observed.savedAt,"fresh later local text",observed.scopedRecordVersion!);
  if(frozen){
    expect(await buildAnnotationOps(destination)).toEqual([frozen]); // exact earlier operation and base remain
    // A genuine later snapshot of the frozen revision and its exact ACK
    // rebase rather than erase the newer local note.
    expect(await applyAnnotationPage(destination,[change(frozen,7)],"7",true)).toBe(1);
    await settleAnnotationOps(destination,{ack:[frozen.op_id],conflicts:[]},[frozen]);
    const successor=(await buildAnnotationOps(destination))[0];
    expect(successor).toMatchObject({id,base_rev:7,patch:{note:"fresh later local text"}});
    expect(successor.op_id).not.toBe(frozen.op_id);
  }else{
    const next=(await buildAnnotationOps(destination))[0];
    expect(next).toMatchObject({id,base_rev:6,patch:{note:"fresh later local text"}});
  }
  expect((await read()).note).toBe("fresh later local text");
  expect((await read()).syncState).toBe("pending");
});


it("new explicit excerpt keeps its kind through note/reselection and is not eligible on an old desktop",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!;
  const pair=permit.connection.pairingId!;
  const id=await saveScopedAnnotation(permit,{...fields,kind:"excerpt"},null);
  const read=async()=> (await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`];
  const first=await read();
  expect(first).toMatchObject({kind:"excerpt",note:fields.note,syncState:"pending"});
  expect(first.kindDelivery).toBeUndefined(); // unknown isn't a confirmed unsupported peer
  await updateScopedAnnotationNote(permit,"p",id,first.savedAt,"changed idea",first.scopedRecordVersion!);
  const edited=await read();
  expect(edited).toMatchObject({kind:"excerpt",note:"changed idea"});
  await expect(updateScopedAnnotationNote(permit,"p",id,edited.savedAt,"wrong category",edited.scopedRecordVersion!,"annotation")).rejects.toThrow("kind changed");
  await saveScopedAnnotation(permit,{...fields,excerpt:"new selection",note:"new idea",timestamp:edited.savedAt+1},
    {id,timestamp:edited.savedAt,versionToken:edited.scopedRecordVersion!});
  expect(await read()).toMatchObject({kind:"excerpt",excerpt:"new selection",note:"new idea"});
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({verified:true,sendable:0,blockedKind:1,kindCapability:"unknown"});
  expect(await buildAnnotationOps(dest,true)).toEqual([]); // caller boolean alone is not capability proof
  expect(await recordAnnotationKindCapability(dest,pair,false)).toBe(true);
  expect(await read()).toMatchObject({kindDelivery:"waiting-capability"});
  expect(await readAnnotationKindState(dest,pair)).toEqual({capability:"unsupported",hydration:"needed"});
  expect(await buildAnnotationOps(dest)).toEqual([]);
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({sendable:0,blockedKind:1,kindCapability:"unsupported"});
  await beginAnnotationKindHydration(dest,pair);
  await expect(recordAnnotationKindCapability(dest,pair,true,true)).rejects.toThrow("terminal page");
  expect(await buildAnnotationOps(dest,true)).toEqual([]); // no premature typed freeze
  await applyAnnotationPage(dest,[],"baseline",true,{kindSupported:true,hydrate:true});
  expect(await recordAnnotationKindCapability(dest,pair,true,true)).toBe(true);
  const [sent]=await buildAnnotationOps(dest,true);
  expect(sent).toMatchObject({id,patch:{kind:"excerpt",excerpt:"new selection",note:"new idea"}});
  const raw=(await listScopedAnnotations(dest)).find(row=>row.id===id)!;
  expect(raw.pending_json).toBe(JSON.stringify(sent));
  expect(await recordAnnotationKindCapability(dest,pair,false)).toBe(true);
  expect(await buildAnnotationOps(dest,true)).toEqual([]);
  expect((await listScopedAnnotations(dest)).find(row=>row.id===id)).toEqual(raw);
});

it("old frozen eight-field operation retains exact ID/JSON, while a later explicit type is its own successor",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  const id=await saveScopedAnnotation(permit,fields,null),[legacy]=await buildAnnotationOps(dest);
  expect(Object.keys(legacy.patch)).toHaveLength(8);
  await updateScopedAnnotationNote(permit,"p",id,fields.timestamp,fields.note,await scopedVersion(permit,id),"excerpt");
  expect(await buildAnnotationOps(dest)).toEqual([legacy]);
  await settleAnnotationOps(dest,{ack:[legacy.op_id],conflicts:[]},[legacy]);
  await applyAnnotationPage(dest,[change(legacy,5)],"5",true);
  await recordAnnotationKindCapability(dest,pair,false);
  const after=(await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`];
  expect(after).toMatchObject({kind:"excerpt",syncState:"pending",kindDelivery:"waiting-capability"});
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({sendable:0,blockedKind:1});
  expect(await buildAnnotationOps(dest)).toEqual([]);
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[change(legacy,5)],"5",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  const [typed]=await buildAnnotationOps(dest,true);
  expect(typed).toMatchObject({id,base_rev:5,patch:{kind:"excerpt"}});
  expect(typed.op_id).not.toBe(legacy.op_id);
});

it("blocked/malformed rows cannot hide the next fifty genuine legacy operations from the wire batch",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,db=getDatabase();
  // Deterministic ordering places all 65 typed rows and one unknown row
  // before 51 eligible legacy rows, across the internal keyset boundary.
  const make=(prefix:string,i:number)=>prefix+"0000000-0000-4000-8000-"+String(i).padStart(12,"0");
  for(const [prefix,count,kind] of [["1",65,"excerpt"],["2",1,"future-kind"],["3",51,undefined]] as const){
    for(let i=0;i<count;i++)await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json) VALUES(?,?,?,?,?,?)",
      [dest,make(prefix,i),"p","c",0,JSON.stringify({...fields,...(kind?{kind}:{})})]);
  }
  const rawUnknown=(await listScopedAnnotations(dest)).find(row=>row.id===make("2",0))!;
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({verified:false,sendable:51,blockedKind:65});
  const sent=await buildAnnotationOps(dest);
  expect(sent.map(op=>op.id)).toEqual(Array.from({length:50},(_,i)=>make("3",i)));
  expect(sent.every(op=>Object.keys(op.patch).length===8)).toBe(true);
  expect((await listScopedAnnotations(dest)).find(row=>row.id===rawUnknown.id)).toEqual(rawUnknown);
  const unknown=(await readReaderAnnotations({},permit,"p")).p.c[`0|${rawUnknown.id}`];
  expect(unknown).toMatchObject({excerpt:fields.excerpt,note:fields.note,kindUnverified:true,syncState:"unverified"});
  expect(unknown.kind).toBeUndefined();
  expect(unknown.scopedRecordVersion).toBeUndefined();
});

it("authenticated kind hydration enriches only matching same-revision server metadata and never rewrites an old frozen operation",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!,db=getDatabase();
  const id="12345678-1234-4abc-8abc-0123456789ab";
  const remote:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10};
  await applyAnnotationPage(dest,[remote],"5",true);
  await updateScopedAnnotationNote(permit,"p",id,fields.timestamp,"unsent idea",await scopedVersion(permit,id));
  const [frozen]=await buildAnnotationOps(dest),before=(await listScopedAnnotations(dest))[0];
  await setSetting("sync.cursor.v1","general-preserve");
  await beginAnnotationKindHydration(dest,pair);
  expect(await annotationCursor(dest)).toBe("");
  const mismatched={...remote,fields:{...fields,note:"wrong note at same revision",kind:"excerpt"}};
  await expect(applyAnnotationPage(dest,[mismatched],"bad",true,{kindSupported:true,hydrate:true})).rejects.toThrow("revision changed");
  expect((await listScopedAnnotations(dest))[0]).toEqual(before);
  expect(await annotationCursor(dest)).toBe("");
  expect(await applyAnnotationPage(dest,[{...remote,fields:{...fields,kind:"excerpt"}}],"5",true,{kindSupported:true,hydrate:true})).toBe(1);
  const after=(await listScopedAnnotations(dest))[0];
  expect(after).toMatchObject({pending_json:before.pending_json,dirty:before.dirty,awaiting_pull:before.awaiting_pull,server_rev:5});
  expect(after.local_json).toBe(before.local_json); // no unconfirmed type on dirty legacy input
  expect(JSON.parse(after.local_json).kind).toBeUndefined();
  expect(JSON.parse(after.server_json!)).toMatchObject({kind:"excerpt",note:fields.note});
  expect(await db.getFirstAsync("SELECT value FROM kv WHERE key='sync.cursor.v1'")).toEqual({value:"general-preserve"});
  await recordAnnotationKindCapability(dest,pair,true,true);
  expect(await buildAnnotationOps(dest,true)).toEqual([frozen]);
  expect(after.pending_json).toBe(JSON.stringify(frozen));
});

it("typed exact ACK cannot be proven by a differently typed remote snapshot",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  const id=await saveScopedAnnotation(permit,{...fields,kind:"excerpt"},null);
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[],"",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  const [sent]=await buildAnnotationOps(dest,true);
  await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  await applyAnnotationPage(dest,[{...change(sent,5),fields:{...sent.patch,kind:"annotation"}}],"5",true,{kindSupported:true});
  const row=(await listScopedAnnotations(dest))[0];
  expect(row).toMatchObject({id,pending_json:JSON.stringify(sent),dirty:1,awaiting_pull:1});
  expect(JSON.parse(row.local_json).kind).toBe("excerpt");
  expect(JSON.parse(row.server_json!).kind).toBe("annotation");
  expect((await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`]).toMatchObject({
    kind:"excerpt",syncState:"conflict",conflict:{remote:{kind:"annotation",revision:5}}});
  expect(await buildAnnotationOps(dest,true)).toEqual([]);
});

it("explicit local-only marker type persists; legacy stays unclassified until author choice, future raw leaf stays read-only",async()=>{
  const db=getDatabase();
  const raw=JSON.stringify({p:{c:{"0":{excerpt:"旧摘录",note:"之前有想法",savedAt:1},"1":{excerpt:"未知类型",note:"保留原文",savedAt:2,kind:"future"}}}});
  await setSetting(NOVEL_ANNOTATIONS_KEY,raw);
  let records=await getNovelAnnotations(undefined,true);
  expect(records.p.c["0"].kind).toBeUndefined();
  expect(records.p.c["0"].localRecordVersion).toBeTruthy();
  expect(records.p.c["1"]).toMatchObject({kindUnverified:true,excerpt:"未知类型"});
  expect(records.p.c["1"].localRecordVersion).toBeUndefined();
  await expect(saveNovelAnnotation("p","c",1,{excerpt:"不应覆盖",note:"",kind:"excerpt"},null)).rejects.toThrow();
  await expect(deleteNovelAnnotation("p","c",1,null)).rejects.toThrow();
  expect(await db.getFirstAsync("SELECT value FROM kv WHERE key=?",[NOVEL_ANNOTATIONS_KEY])).toEqual({value:raw});
  await saveNovelAnnotation("p","c",0,{excerpt:"旧摘录",note:"新增想法"},records.p.c["0"].localRecordVersion);
  records=await getNovelAnnotations(undefined,true);
  expect(records.p.c["0"].kind).toBeUndefined();
  await saveNovelAnnotation("p","c",0,{excerpt:"旧摘录",note:"新增想法",kind:"excerpt"},records.p.c["0"].localRecordVersion);
  records=await getNovelAnnotations(undefined,true);
  await saveNovelAnnotation("p","c",0,{excerpt:"旧摘录",note:"更多想法"},records.p.c["0"].localRecordVersion);
  records=await getNovelAnnotations(undefined,true);
  expect(records.p.c["0"]).toMatchObject({kind:"excerpt",note:"更多想法"});
  expect(records.p.c["1"]).toMatchObject({kindUnverified:true,excerpt:"未知类型"});
  await expect(saveNovelAnnotation("p","c",0,{excerpt:"旧摘录",note:"更多想法",kind:"annotation"},records.p.c["0"].localRecordVersion)).rejects.toThrow();
});


it("hydration classifies only the clean identical old projection, dirty unclassified edit requires review",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  const cleanId="42345678-1234-4abc-8abc-0123456789ab",dirtyId="52345678-1234-4abc-8abc-0123456789ab";
  const old=(id:string):Change=>({entity:"novel_annotation",id,rev:5,deleted:false,fields,updated_at:10});
  await applyAnnotationPage(dest,[old(cleanId),old(dirtyId)],"5",true);
  await updateScopedAnnotationNote(permit,"p",dirtyId,fields.timestamp,"my unclassified idea",await scopedVersion(permit,dirtyId));
  const original=(await listScopedAnnotations(dest)).find(row=>row.id===dirtyId)!;
  await beginAnnotationKindHydration(dest,pair);
  const updates=[cleanId,dirtyId].map(id=>({...old(id),fields:{...fields,kind:"excerpt"}}));
  expect(await applyAnnotationPage(dest,updates,"5",true,{kindSupported:true,hydrate:true})).toBe(2);
  await recordAnnotationKindCapability(dest,pair,true,true);
  const records=(await readReaderAnnotations({},permit,"p")).p.c;
  expect(records[`0|${cleanId}`]).toMatchObject({kind:"excerpt",syncState:"synced"});
  expect(records[`0|${dirtyId}`]).toMatchObject({note:"my unclassified idea",syncState:"conflict",conflict:{remote:{kind:"excerpt"}}});
  expect(records[`0|${dirtyId}`].kind).toBeUndefined();
  const changed=(await listScopedAnnotations(dest)).find(row=>row.id===dirtyId)!;
  expect(changed.local_json).toBe(original.local_json);
  expect(changed).toMatchObject({dirty:1,awaiting_pull:0,pending_json:null});
  expect(await buildAnnotationOps(dest,true)).toEqual([]);
  expect(await applyAnnotationPage(dest,updates,"5",true,{kindSupported:true})).toBe(0);
});

it.each(["exact-ack","no-ack","mismatching-typed"] as const)("typed frozen readback after legacy downgrade and same-revision hydration (%s)",async scenario=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[],"0",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  const id=await saveScopedAnnotation(permit,{...fields,kind:"excerpt"},null);
  const [sent]=await buildAnnotationOps(dest,true);
  if(scenario!=="no-ack")await settleAnnotationOps(dest,{ack:[sent.op_id],conflicts:[]},[sent]);
  await recordAnnotationKindCapability(dest,pair,false);
  const {kind:_,...oldFields}=sent.patch;
  const legacy=change({...sent,patch:oldFields},5);
  await applyAnnotationPage(dest,[legacy],"5",true);
  const before=(await listScopedAnnotations(dest))[0];
  expect(before).toMatchObject({id,dirty:1,pending_json:JSON.stringify(sent),awaiting_pull:scenario==="no-ack"?0:1});
  expect(await countCurrentAnnotationSyncWork()).toMatchObject({sendable:0,awaitingReadback:scenario==="no-ack"?0:1,
    blockedKind:scenario==="no-ack"?1:0});
  expect(await buildAnnotationOps(dest)).toEqual([]);
  await beginAnnotationKindHydration(dest,pair);
  const typed={...legacy,fields:{...legacy.fields,kind:scenario==="mismatching-typed"?"annotation":"excerpt"}};
  expect(await applyAnnotationPage(dest,[typed],"5",true,{kindSupported:true,hydrate:true})).toBe(1);
  await recordAnnotationKindCapability(dest,pair,true,true);
  const after=(await listScopedAnnotations(dest))[0];
  expect(JSON.parse(after.local_json).kind).toBe("excerpt");
  if(scenario==="exact-ack"){
    expect(after).toMatchObject({id,server_rev:5,dirty:0,pending_json:null,awaiting_pull:0});
    expect(await buildAnnotationOps(dest,true)).toEqual([]);
  }else{
    expect(after).toMatchObject({local_json:before.local_json,dirty:1,pending_json:before.pending_json,awaiting_pull:before.awaiting_pull});
    expect(JSON.parse(after.server_json!).kind).toBe(scenario==="mismatching-typed"?"annotation":"excerpt");
  }
  const repeated=await applyAnnotationPage(dest,[typed],"5",true,{kindSupported:true});
  // Re-reading the same authoritative revision must neither settle an
  // incompatible type nor generate another visible change.
  expect(repeated).toBe(0);
  if(scenario==="mismatching-typed"){
    expect((await listScopedAnnotations(dest))[0]).toMatchObject({pending_json:before.pending_json,dirty:1,awaiting_pull:1,conflict_json:expect.any(String)});
    expect(await applyAnnotationPage(dest,[typed],"5",true,{kindSupported:true})).toBe(0);
  }
});

it.each([false,true])("a newer untyped snapshot preserves known kind only for an old-peer projection (cap2=%s)",async capable=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  const id="62345678-1234-4abc-8abc-0123456789ab";
  const typed:Change={entity:"novel_annotation",id,rev:5,deleted:false,fields:{...fields,kind:"excerpt"},updated_at:10};
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[typed],"5",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  if(!capable)await recordAnnotationKindCapability(dest,pair,false);
  expect(await applyAnnotationPage(dest,[{...typed,rev:6,fields:{...fields,note:"restored legacy snapshot"}}],"6",true,{kindSupported:capable})).toBe(1);
  const row=(await listScopedAnnotations(dest))[0],entry=(await readReaderAnnotations({},permit,"p")).p.c[`0|${id}`];
  expect(entry.note).toBe("restored legacy snapshot");
  expect(entry.kind).toBe(capable?undefined:"excerpt");
  expect(row.dirty).toBe(capable?0:1);
  expect(entry.syncState).toBe(capable?"synced":"pending");
  expect(await buildAnnotationOps(dest,capable)).toEqual([]);
});

it("same-destination re-pairing cannot inherit previous capability or send a frozen typed request",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!;
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[],"",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  await saveScopedAnnotation(permit,{...fields,kind:"excerpt"},null);
  const [op]=await buildAnnotationOps(dest,true),before=(await listScopedAnnotations(dest))[0];
  const {pairingId:_,lastSeenAt:__,...meta}=permit.connection;
  await saveConnection({token:"a".repeat(64),meta});
  const next=(await (await import("../novelProgress")).captureNovelProgressPermit())!;
  expect(novelDraftDestination(next.connection)).toBe(dest);
  expect(next.connection.pairingId).not.toBe(pair);
  expect(await readAnnotationKindState(dest,next.connection.pairingId)).toEqual({capability:"unknown",hydration:"needed"});
  await expect(recordAnnotationKindCapability(dest,pair,true,true)).rejects.toThrow();
  expect(await buildAnnotationOps(dest,true)).toEqual([]);
  expect((await listScopedAnnotations(dest))[0]).toEqual(before);
  expect(before.pending_json).toBe(JSON.stringify(op));
});

it("failed capability-state writes roll back independently from the actual annotation cursor",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!,pair=permit.connection.pairingId!,db=getDatabase();
  await beginAnnotationKindHydration(dest,pair);
  await applyAnnotationPage(dest,[],"finished",true,{kindSupported:true,hydrate:true});
  await recordAnnotationKindCapability(dest,pair,true,true);
  await db.execAsync(`CREATE TRIGGER prevent_kind_update BEFORE UPDATE ON kv
    WHEN OLD.key LIKE 'novel.annotationKindCapability.v1:%' BEGIN SELECT RAISE(IGNORE); END;`);
  await expect(recordAnnotationKindCapability(dest,pair,false)).rejects.toThrow("not persisted");
  expect(await readAnnotationKindState(dest,pair)).toEqual({capability:"supported",hydration:"complete"});
  expect(await annotationCursor(dest)).toBe("finished");
});

it("write-only explicit annotation note requirement leaves legacy, excerpt and old abnormal stored data intact",async()=>{
  const {permit}=await openVerifiedHistorySource("p","c"),dest=novelDraftDestination(permit.connection)!;
  await expect(saveScopedAnnotation(permit,{...fields,kind:"annotation",note:"  \n "},null)).rejects.toThrow("批注内容不能为空");
  const typed=await saveScopedAnnotation(permit,{...fields,kind:"annotation"},null);
  const legacy=await saveScopedAnnotation(permit,{...fields,note:""},null);
  await saveScopedAnnotation(permit,{...fields,kind:"excerpt",note:""},null);
  const token=await scopedVersion(permit,typed),before=await listScopedAnnotations(dest);
  await expect(updateScopedAnnotationNote(permit,"p",typed,fields.timestamp,"  ",token)).rejects.toThrow("批注内容不能为空");
  await expect(saveScopedAnnotation(permit,{...fields,note:""},{id:typed,timestamp:fields.timestamp,versionToken:token})).rejects.toThrow("批注内容不能为空");
  await expect(updateScopedAnnotationNote(permit,"p",legacy,fields.timestamp,"",await scopedVersion(permit,legacy),"annotation")).rejects.toThrow("批注内容不能为空");
  expect(await listScopedAnnotations(dest)).toEqual(before);
  await expect(saveNovelAnnotation("local","c",0,{excerpt:"正文",note:"",kind:"annotation"},null)).rejects.toThrow();
  await saveNovelAnnotation("local","c",0,{excerpt:"正文",note:"想法",kind:"annotation"},null);
  const local=await getNovelAnnotations(undefined,true);
  await expect(saveNovelAnnotation("local","c",0,{excerpt:"正文",note:""},local.local.c["0"].localRecordVersion)).rejects.toThrow("批注内容不能为空");
  await saveNovelAnnotation("local","c",1,{excerpt:"正文",note:"",kind:"excerpt"},null);
  const db=getDatabase(),oldId="72345678-1234-4abc-8abc-0123456789ab",oldRaw=JSON.stringify({...fields,kind:"annotation",note:""});
  await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,server_json,server_rev,dirty) VALUES(?,?,?,?,?,?,?,?,0)",
    [dest,oldId,"p","c",0,oldRaw,oldRaw,1]);
  expect((await readReaderAnnotations({},permit,"p")).p.c[`0|${oldId}`]).toMatchObject({kind:"annotation",note:"",syncState:"synced"});
  expect((await listScopedAnnotations(dest)).find(row=>row.id===oldId)?.local_json).toBe(oldRaw);
});

