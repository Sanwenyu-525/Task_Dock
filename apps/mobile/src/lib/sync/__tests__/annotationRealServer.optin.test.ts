/**
 * Opt-in loopback transport acceptance. Rust owns the in-memory DB and TLS server.
 * Default test runs skip this file; no live directory, device, or pairing is accessed.
 * The Rust fixture must set all env values only in its child process, never print tokens.
 * Uses real mobile protocol/crypto/engine/database logic, Node TLS with fixture trust;
 * Android native secure transport and GUI are intentionally NOT covered.
 */
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { request } from "node:https";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import type { FetchLike } from "../client";
import { createSyncClient } from "../client";
import { deriveSyncKey } from "../crypto";
import { syncNow } from "../engine";
import { novelDraftDestination } from "../novelDraftDestination";
import { getDatabase,openDatabase,closeDatabase } from "../../../db/database";
import { saveConnection } from "../../../db/syncConnection";
import { captureNovelProgressPermit } from "../../../db/novelProgress";
import { listScopedAnnotations,saveScopedAnnotation,updateScopedAnnotationNote,buildAnnotationOps,
  readReaderAnnotations,resolveScopedAnnotation,deleteScopedAnnotation } from "../../../db/novelAnnotationSync";

vi.mock("../../../notifications/reminderEngine",()=>({rescheduleAllReminders:async()=>({scheduled:0,skipped:0})}));
const FLAG=process.env.TASKDOCK_ANNOTATION_WIRE_FIXTURE==="1";
interface Fixture {
  baseUrl:string; root:string; pin:string; instanceId:string; projectId:string; chapterId:string;
  first:{deviceId:string;token:string}; second:{deviceId:string;token:string};
  desktopAnnotationId:string;
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function fixture():Fixture {
  let cfg:Fixture;
  try {cfg=JSON.parse(process.env.TASKDOCK_ANNOTATION_WIRE_CONFIG??"");}
  catch {throw new Error("Invalid isolated fixture configuration");}
  const url=new URL(cfg.baseUrl);
  if(url.protocol!=="https:"||url.hostname!=="127.0.0.1"||!url.port||url.origin!==cfg.baseUrl||
    !/^[0-9a-f]{64}$/.test(cfg.pin)||!UUID.test(cfg.desktopAnnotationId)||
    !cfg.instanceId||!cfg.projectId||!cfg.chapterId||
    !cfg.first?.token||!cfg.second?.token||!UUID.test(cfg.first.deviceId)||!UUID.test(cfg.second.deviceId)||
    cfg.first.deviceId===cfg.second.deviceId||cfg.first.token===cfg.second.token)
    throw new Error("Refusing non-isolated fixture");
  const root=realpathSync(cfg.root);
  if(dirname(root).toLowerCase()!==realpathSync(tmpdir()).toLowerCase()||!basename(root).startsWith("taskdock-annotation-wire-"))
    throw new Error("Fixture root is not the reserved temporary directory");
  cfg.root=root;
  return cfg;
}
function pin(cert:Buffer):string {
  return createHash("sha256").update(new X509Certificate(cert).publicKey.export({type:"spki",format:"der"})).digest("hex");
}
function pinnedLoopbackFetch(cfg:Fixture):FetchLike {
  const path=realpathSync(join(cfg.root,"mobile_tls","cert.pem"));
  if(path.toLowerCase()!==resolve(cfg.root,"mobile_tls","cert.pem").toLowerCase())throw new Error("Fixture certificate escaped root");
  const ca=readFileSync(path);
  if(pin(ca)!==cfg.pin)throw new Error("Fixture certificate pin differs");
  return (url,init)=>new Promise((done,fail)=>{
    const target=new URL(url);
    if(target.origin!==cfg.baseUrl || init.signal?.aborted){fail(new Error("Unexpected fixture request"));return;}
    const req=request(target,{
      method:init.method??"GET",headers:init.headers,agent:false,ca,rejectUnauthorized:true,signal:init.signal,
      // Self-signed fixture cert may not contain 127.0.0.1 SAN. Exact SPKI and explicit trusted fixture leaf are mandatory.
      checkServerIdentity:(_hostname,cert)=>cert.raw&&pin(cert.raw)===cfg.pin?undefined:new Error("Fixture TLS pin mismatch"),
    },res=>{
      const chunks:Buffer[]=[];let size=0;
      res.on("data",(part:Buffer)=>{
        size+=part.length;if(size>2_000_000){req.destroy(new Error("Fixture response too large"));return;}chunks.push(part);
      });
      res.on("end",()=>{const status=res.statusCode??0;const body=Buffer.concat(chunks);done({ok:status>=200&&status<300,status,json:async()=>JSON.parse(body.toString("utf8"))});});
      res.on("error",()=>fail(new Error("Fixture response failed")));
    });
    req.setTimeout(5000,()=>req.destroy(new Error("Fixture timeout")));
    req.on("error",()=>fail(new Error("Fixture TLS/HTTP request failed")));
    req.end(init.body);
  });
}

it.skipIf(!FLAG)("actual TLS desktop <-> mobile annotation entity, exact replay/CAS/tombstone",async()=>{
  const cfg=fixture(), fetchImpl=pinnedLoopbackFetch(cfg);
  const key=await deriveSyncKey(cfg.second.token);
  const peer=createSyncClient({baseUrl:cfg.baseUrl,deviceId:cfg.second.deviceId,token:cfg.second.token,syncKey:key,fetchImpl});
  // Assert synthetic marker before enabling mobile write paths.
  const intro=await peer.pull("",500,"novel_project,novel_chapter");
  expect(intro.supportedEntities).toContain("novel_annotation");
  expect(intro.changes.some(c=>c.entity==="novel_project"&&c.id===cfg.projectId&&c.fields.name==="__taskdock_annotation_wire_fixture__")).toBe(true);
  expect(intro.changes.some(c=>c.entity==="novel_annotation")).toBe(false);
  await openDatabase();
  try{
    await saveConnection({token:cfg.first.token,meta:{baseUrl:cfg.baseUrl,host:"127.0.0.1",port:Number(new URL(cfg.baseUrl).port),serverName:"isolated fixture",
      deviceId:cfg.first.deviceId,platform:"android",instanceId:cfg.instanceId,fingerprint:"01234567",tlsFingerprint:cfg.pin,
      pairedAt:new Date().toISOString()}});
    await syncNow({fetchImpl});
    const permit=await captureNovelProgressPermit();
    if(!permit)throw new Error("No verified isolate mirror");
    const dest=novelDraftDestination(permit.connection)!;
    expect(await getDatabase().getFirstAsync("SELECT name FROM novel_projects WHERE id=?",[cfg.projectId])).toEqual({name:"__taskdock_annotation_wire_fixture__"});
    expect((await listScopedAnnotations(dest)).some(r=>r.id===cfg.desktopAnnotationId)).toBe(true);
    const fields={projectId:cfg.projectId,chapterId:cfg.chapterId,paragraphIndex:0,excerpt:"fixture source",note:"phone original",anchorHash:null,chapterHash:null,timestamp:Date.now()};
    const id=await saveScopedAnnotation(permit,fields,null);
    const version=async()=>{
      const row=(await readReaderAnnotations({},permit))[cfg.projectId][cfg.chapterId][`0|${id}`];
      expect(row.scopedRecordVersion).toMatch(/^[0-9a-f]{64}$/);
      return row.scopedRecordVersion!;
    };
    const [frozen]=(await buildAnnotationOps(dest)).filter(o=>o.id===id);
    // The desktop receives real encrypted POST, then the test adapter loses the response.
    let lost=false;
    await expect(syncNow({fetchImpl:async(url,init)=>{
      const response=await fetchImpl(url,init);
      if(new URL(url).pathname==="/v1/ops"&&!lost){lost=true;return {...response,json:async()=>{throw new Error("Synthetic response loss")}};}
      return response;
    }})).rejects.toThrow();
    expect(lost).toBe(true);
    expect((await buildAnnotationOps(dest)).find(o=>o.id===id)).toEqual(frozen);
    await updateScopedAnnotationNote(permit,cfg.projectId,id,fields.timestamp,"phone successor",await version());
    await syncNow({fetchImpl});
    await syncNow({fetchImpl});
    const read=async()=>(await listScopedAnnotations(dest)).find(r=>r.id===id)!;
    const settled=await read();
    expect(settled.dirty).toBe(0);
    expect(JSON.parse(settled.local_json).note).toBe("phone successor");
    expect(settled.server_rev).toBeGreaterThan(0);
    const base=JSON.parse(settled.local_json) as typeof fields;
    await updateScopedAnnotationNote(permit,cfg.projectId,id,base.timestamp,"local conflict",await version());
    const peerResult=await peer.push([{entity:"novel_annotation",op_id:randomUUID(),id,base_rev:settled.server_rev,
      patch:{...base,note:"peer conflict",timestamp:base.timestamp+1},deleted:false}]);
    expect(peerResult.ack).toHaveLength(1);
    await syncNow({fetchImpl});
    const conflict=(await readReaderAnnotations({},permit))[cfg.projectId][cfg.chapterId][`0|${id}`].conflict!;
    expect(conflict.remote?.note).toBe("peer conflict");
    await resolveScopedAnnotation(permit,cfg.projectId,id,conflict.token,"local");
    await syncNow({fetchImpl});
    const resolved=await read();
    expect(resolved.dirty).toBe(0);
    expect(JSON.parse(resolved.local_json).note).toBe("local conflict");
    await deleteScopedAnnotation(permit,cfg.projectId,id,JSON.parse(resolved.local_json).timestamp,await version());
    await syncNow({fetchImpl});
    expect((await listScopedAnnotations(dest)).some(r=>r.id===id)).toBe(false);
    const tombstone=await peer.pull("",500,"novel_annotation");
    expect(tombstone.changes.find(c=>c.entity==="novel_annotation"&&c.id===id)?.deleted).toBe(true);
    const resurrection=await peer.push([{entity:"novel_annotation",op_id:randomUUID(),id,base_rev:0,patch:fields,deleted:false}]);
    expect(resurrection.ack).toHaveLength(0);
    expect(resurrection.conflicts).toHaveLength(1);
  } finally {peer.cancel();await closeDatabase();}
},90_000);
