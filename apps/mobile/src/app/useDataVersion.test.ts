/* @vitest-environment jsdom */
import React, { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDataVersion } from "./useDataVersion";
import { getLocalDataRevision, notifyLocalChange, notifyLocalSyncPending } from "../lib/sync/localChange";
import { getSyncDataRevision, notifySyncDataChanged } from "../lib/sync/refreshSignal";

vi.mock("../notifications/actions",()=>({subscribeReminderActions:()=>()=>undefined}));

const changedRound={at:1,pulled:1,applied:1,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:true};
const mounts:Array<{host:HTMLElement;root:ReturnType<typeof createRoot>}>=[];
function mount(){
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  const host=document.createElement("div");document.body.appendChild(host);
  const root=createRoot(host);mounts.push({host,root});return {host,root};
}
afterEach(async()=>{
  for(const {host,root} of mounts.splice(0)){await act(async()=>root.unmount());host.remove();}
});

describe("committed UI invalidation snapshots",()=>{
  it.each(["sync", "local"] as const)("commit before the passive subscription is visible: %s",async(origin)=>{
    const {host,root}=mount();
    const initialRevision=getLocalDataRevision()+getSyncDataRevision();
    // The catalog reads a committed mirror snapshot while rendering. A write
    // commits in the layout→passive window, before the original effect listener.
    let wordCount=0;
    const seen:number[]=[];
    function CatalogProbe(){
      const [version]=useDataVersion();
      seen.push(version);
      useLayoutEffect(()=>{
        wordCount=7;
        if(origin==="sync") notifySyncDataChanged(changedRound);
        else notifyLocalChange();
      },[]);
      return React.createElement("output",{"data-revision":version},String(wordCount));
    }
    await act(async()=>root.render(React.createElement(CatalogProbe)));
    expect(seen[0]).toBe(initialRevision);
    expect(host.querySelector("output")?.textContent).toBe("7");
    expect(host.querySelector("output")?.getAttribute("data-revision")).toBe(String(initialRevision+1));
  });

  it("ordinary changes and explicit bumps progress once; empty remote round does not rerender",async()=>{
    const {host,root}=mount();let bump!:()=>void;const renders:number[]=[];
    function CatalogProbe(){
      const [version,advance]=useDataVersion();bump=advance;renders.push(version);
      return React.createElement("output",null,String(version));
    }
    await act(async()=>root.render(React.createElement(CatalogProbe)));
    const before=Number(host.textContent),renderCount=renders.length;
    await act(async()=>notifySyncDataChanged({...changedRound,pulled:0,applied:0}));
    expect(renders).toHaveLength(renderCount);
    // A real persisted reading-position outbox commit needs delivery, not a
    // reader reset that would report the same paragraph all over again.
    await act(async()=>notifyLocalSyncPending());
    expect(renders).toHaveLength(renderCount);
    await act(async()=>notifySyncDataChanged(changedRound));
    expect(Number(host.textContent)).toBe(before+1);
    await act(async()=>notifyLocalChange());
    expect(Number(host.textContent)).toBe(before+2);
    await act(async()=>bump());
    expect(Number(host.textContent)).toBe(before+3);
  });
});
