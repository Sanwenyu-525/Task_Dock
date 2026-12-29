/* @vitest-environment jsdom */
// Real route hook + existing auto scheduler + isolated mobile SQLite pairing.
// No native transport or user database: only the held hint/pull peer is fake.
import React,{act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {Route} from "../lib/nav";
import type {NovelChangeWaitOutcome} from "../lib/sync/novelEventWait";
import {openDatabase,closeDatabase} from "../db/database";
import {saveConnection} from "../db/syncConnection";
import {saveSyncCursor} from "../db/sync";
import {setAutoSyncForeground,cancelAutoSync,setNovelFreshnessActive} from "../lib/sync/autoSync";
import {useNovelFreshnessLease} from "./useNovelFreshnessLease";

const io=vi.hoisted(()=>({wifi:true,wait:vi.fn(),sync:vi.fn()}));
vi.mock("../lib/net/network",()=>({probeNetworkMetering:()=>"unmetered",probeUnmeteredWifi:()=>io.wifi}));
vi.mock("../lib/sync/novelEventWait",()=>({waitForNovelChange:io.wait}));
vi.mock("../lib/sync/engine",()=>({isSyncing:()=>false,observeSyncRound:()=>null,syncNow:io.sync}));
const complete=()=>({at:Date.now(),pulled:0,applied:0,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:true});
function idleWait(signal:AbortSignal):Promise<NovelChangeWaitOutcome>{
  return new Promise(resolve=>{
    const stop=()=>{clearTimeout(timer);resolve("cancelled");};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve("idle");},12_000);
    if(signal.aborted)stop();else signal.addEventListener("abort",stop,{once:true});
  });
}
async function pair(id:string,host="192.168.0.103"){
  await saveConnection({token:"a".repeat(64),meta:{instanceId:id,host,port:47822,baseUrl:`https://${host}:47822`,
    serverName:"fixture",deviceId:id,platform:"android",fingerprint:"12345678",tlsFingerprint:"b".repeat(64),pairedAt:"2026-12-28T00:00:00Z"}});
}
const shelf:Route={uid:1,key:"novels"};
const reader:Route={uid:2,key:"novel_reader",novelProjectId:"p",novelChapterId:"c1"};
const editor:Route={uid:3,key:"novel_editor",novelProjectId:"p",novelChapterId:"c1"};
const search:Route={uid:4,key:"novel_search",novelProjectId:"p"};
let root:ReturnType<typeof createRoot>,host:HTMLElement;
async function show(top:Route|null){
  // Keep the same component instance across route updates.
  await act(async()=>root.render(React.createElement(RouteHost,{top})));
  await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
}
function RouteHost({top}:{top:Route|null}){useNovelFreshnessLease(top);return null;}
async function elapse(ms:number){await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});}
beforeEach(async()=>{
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  setAutoSyncForeground(false);setNovelFreshnessActive(false);cancelAutoSync();
  await closeDatabase();await openDatabase();await pair("A");await saveSyncCursor("3");
  host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);
  io.wifi=true;io.wait.mockReset();io.sync.mockReset();
  io.wait.mockImplementation((_connection,_token,_cursor,signal:AbortSignal)=>idleWait(signal));
  io.sync.mockImplementation(async()=>complete());
  vi.useFakeTimers();setAutoSyncForeground(true);await elapse(10);
});
afterEach(async()=>{
  await act(async()=>root.unmount());host.remove();setAutoSyncForeground(false);setNovelFreshnessActive(false);cancelAutoSync();
  await elapse(1);await closeDatabase();vi.useRealTimers();
});

describe("only visible shelf/Reader shares the existing guarded change waiter",()=>{
  it("route transitions keep exactly one wait through shelf, Reader, chapter change; Editor/search/exit release it",async()=>{
    await show(null);expect(io.wait).not.toHaveBeenCalled();
    await show({...reader,novelProjectId:undefined});expect(io.wait).not.toHaveBeenCalled();
    await show(shelf);expect(io.wait).toHaveBeenCalledTimes(1);
    const firstSignal=io.wait.mock.calls[0][3] as AbortSignal;
    await show(reader);await show({...reader,uid:22,novelChapterId:"c2"});await show(shelf);
    expect(io.wait).toHaveBeenCalledTimes(1);expect(firstSignal.aborted).toBe(false);
    await show(editor);expect(firstSignal.aborted).toBe(true);await elapse(60_000);expect(io.sync).not.toHaveBeenCalled();
    await show(reader);expect(io.wait).toHaveBeenCalledTimes(2);
    const secondSignal=io.wait.mock.calls[1][3] as AbortSignal;
    await show(search);expect(secondSignal.aborted).toBe(true);
    await show(reader);expect(io.wait).toHaveBeenCalledTimes(3);
    const thirdSignal=io.wait.mock.calls[2][3] as AbortSignal;
    await show(null);expect(thirdSignal.aborted).toBe(true);await elapse(60_000);expect(io.sync).not.toHaveBeenCalled();
  });

  it("leaving Reader invalidates an already-held hint before late native completion",async()=>{
    let release!:(value:NovelChangeWaitOutcome)=>void;
    io.wait.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    await show(reader);const signal=io.wait.mock.calls[0][3] as AbortSignal;
    await act(async()=>root.render(React.createElement(RouteHost,{top:editor})));
    expect(signal.aborted).toBe(true);
    release("changed");await elapse(120_000);
    expect(io.sync).not.toHaveBeenCalled();expect(io.wait).toHaveBeenCalledTimes(1);
  });

  it("old paired Reader's late hint never retargets a new desktop, only explicit new route entry starts a new lease",async()=>{
    let release!:(value:NovelChangeWaitOutcome)=>void;
    io.wait.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    await show(reader);const oldSignal=io.wait.mock.calls[0][3] as AbortSignal;
    await pair("B","192.168.0.104");expect(oldSignal.aborted).toBe(true);
    await show({...reader,uid:40});expect(io.wait).toHaveBeenCalledTimes(1);
    release("changed");await elapse(100);expect(io.sync).not.toHaveBeenCalled();
    expect(io.wait).toHaveBeenCalledTimes(1);
    await show(editor);await show(reader);expect(io.wait).toHaveBeenCalledTimes(2);
    expect(io.wait.mock.calls[1][0]).toMatchObject({instanceId:"B"});
    expect(io.sync).not.toHaveBeenCalled();
  });

  it("Reader's foreground exit stops held wait; old-server fallback stays same Wi-Fi and stops outside Viewer",async()=>{
    io.wait.mockResolvedValue("unsupported");
    await show(reader);expect(io.wait).toHaveBeenCalledTimes(1);
    io.wifi=false;await elapse(60_000);expect(io.sync).not.toHaveBeenCalled();
    io.wifi=true;await elapse(60_000);expect(io.sync).toHaveBeenCalledTimes(1);
    setAutoSyncForeground(false);await elapse(120_000);expect(io.sync).toHaveBeenCalledTimes(1);
    setAutoSyncForeground(true);await elapse(60_100);expect(io.sync).toHaveBeenCalledTimes(2);
    await show(editor);await elapse(120_000);expect(io.sync).toHaveBeenCalledTimes(2);
  });
});
