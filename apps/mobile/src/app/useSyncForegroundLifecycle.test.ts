/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncForegroundLifecycle } from "./useSyncForegroundLifecycle";

const state = vi.hoisted(() => ({
  current: null as string | null,
  listeners: new Set<(value: string)=>void>(),
  foreground: vi.fn(), request: vi.fn(), transfer: vi.fn(), flush: vi.fn(async()=>undefined),
}));
vi.mock("react-native",()=>({AppState:{
  get currentState(){return state.current;},
  addEventListener:(_event:string, listener:(value:string)=>void)=>{
    state.listeners.add(listener);return {remove:()=>state.listeners.delete(listener)};
  },
}}));
vi.mock("../lib/sync/autoSync",()=>({setAutoSyncForeground:state.foreground,requestAutoSync:state.request}));
vi.mock("../lib/sync/fileTransferTasks",()=>({fileTransferTasks:{setForeground:state.transfer}}));
vi.mock("../lib/safeLog",()=>({safeLog:{flush:state.flush}}));

let host:HTMLElement, root:ReturnType<typeof createRoot>;
let mounted=false;
beforeEach(()=>{
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  state.foreground.mockClear();state.request.mockClear();state.transfer.mockClear();state.flush.mockClear();
  state.listeners.clear();host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);mounted=true;
});
afterEach(async()=>{if(mounted)await act(async()=>root.unmount());host.remove();});
function emit(next:string){state.current=next;for(const listener of [...state.listeners])listener(next);}
async function shell(){
  const bump=vi.fn(),consume=vi.fn();
  function Probe(){useSyncForegroundLifecycle(bump,consume);return null;}
  await act(async()=>root.render(React.createElement(Probe)));return {bump,consume};
}

describe("native foreground sync opportunities",()=>{
  it.each(["background","inactive",null])("mount in %s does not start a foreground request",async(initial)=>{
    state.current=initial;const {bump,consume}=await shell();
    expect(state.foreground.mock.calls).toEqual([[false]]);
    expect(state.transfer.mock.calls).toEqual([[false]]);
    expect(state.request).not.toHaveBeenCalled();
    expect(bump).not.toHaveBeenCalled();expect(consume).toHaveBeenCalledTimes(1);
    await act(async()=>{emit("active");emit("active");});
    expect(state.foreground.mock.calls).toEqual([[false],[true]]);
    expect(state.request.mock.calls).toEqual([["foreground"]]);
    expect(bump).toHaveBeenCalledTimes(1);expect(consume).toHaveBeenCalledTimes(2);
  });
  it("real foreground mount starts once; exit and late callback do not grant a lease",async()=>{
    state.current="active";const {bump,consume}=await shell();
    expect(state.request.mock.calls).toEqual([["startup"]]);
    expect(state.foreground.mock.calls).toEqual([[true]]);
    await act(async()=>{emit("background");emit("inactive");});
    expect(state.flush).toHaveBeenCalledTimes(1);expect(state.foreground.mock.calls).toEqual([[true],[false]]);
    await act(async()=>emit("active"));
    expect(state.request.mock.calls).toEqual([["startup"],["foreground"]]);
    expect(bump).toHaveBeenCalledTimes(1);expect(consume).toHaveBeenCalledTimes(2);
    const late=[...state.listeners][0];
    await act(async()=>{root.unmount();mounted=false;});
    expect(state.listeners.size).toBe(0);
    expect(state.foreground.mock.calls.at(-1)).toEqual([false]);
    expect(state.transfer.mock.calls.at(-1)).toEqual([false]);
    late("active");expect(state.request).toHaveBeenCalledTimes(2);
  });
});
