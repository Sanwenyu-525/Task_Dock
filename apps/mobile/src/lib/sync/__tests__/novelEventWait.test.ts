import {describe,expect,it,vi} from "vitest";
import {normalizeWaitSince,waitForNovelChange} from "../novelEventWait";
import type {PairedConnection} from "../../../db/syncConnection";
import type {FetchLike} from "../client";

const token="a".repeat(64);
const pair:PairedConnection={baseUrl:"https://192.168.0.103:47822",host:"192.168.0.103",port:47822,serverName:"synthetic",deviceId:"device",platform:"android",instanceId:"server",fingerprint:"",tlsFingerprint:"b".repeat(64),pairedAt:"2026-01-01T00:00:00Z",lastSeenAt:null};

describe("optional pinned novel change wait",()=>{
  it("validates exact i64 cursor without advancing/rewriting existing cursor",()=>{
    expect(normalizeWaitSince("")).toBe("0");
    expect(normalizeWaitSince("9223372036854775807")).toBe("9223372036854775807");
    for(const bad of ["-1","01","1e3","9223372036854775808","opaque","1&x=2"])expect(normalizeWaitSince(bad)).toBeNull();
  });
  it("requests only the exact metadata endpoint and accepts boolean hint",async()=>{
    const fetch:FetchLike=vi.fn(async()=>({ok:true,status:200,json:async()=>({changed:true})}));
    expect(await waitForNovelChange(pair,token,"3",new AbortController().signal,fetch)).toBe("changed");
    expect(fetch).toHaveBeenCalledWith("https://192.168.0.103:47822/v1/changes/wait?since=3",{method:"GET",headers:{Accept:"application/json",Authorization:`Bearer ${token}`},signal:expect.any(AbortSignal)});
  });
  it.each([[404,"unsupported"],[429,"rate_limited"],[503,"unavailable"],[401,"unauthorized"],[403,"blocked"]] as const)("maps HTTP %s safely",async(status,wanted)=>{
    const fetch:FetchLike=async()=>({ok:false,status,json:async()=>{throw Error("should not read error body");}});
    expect(await waitForNovelChange(pair,token,"3",new AbortController().signal,fetch)).toBe(wanted);
  });
  it("rejects a server hint with content or cursor and never uses TOFU",async()=>{
    const fetch:FetchLike=vi.fn(async()=>({ok:true,status:200,json:async()=>({changed:true,cursor:"9"})}));
    expect(await waitForNovelChange(pair,token,"3",new AbortController().signal,fetch)).toBe("blocked");
    expect(await waitForNovelChange({...pair,tlsFingerprint:""},token,"3",new AbortController().signal,fetch)).toBe("blocked");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("malformed response JSON is blocked rather than treated as a legacy server",async()=>{
    const fetch:FetchLike=async()=>({ok:true,status:200,json:async()=>{throw new Error("invalid JSON");}});
    expect(await waitForNovelChange(pair,token,"3",new AbortController().signal,fetch)).toBe("blocked");
  });
  it("binds a private watch header but requires an explicit capability marker",async()=>{
    const version="1".repeat(64),ctrl=new AbortController();
    const fetch:FetchLike=vi.fn(async()=>({ok:true,status:200,json:async()=>({changed:true,draftReceiptWatch:true})}));
    expect(await waitForNovelChange(pair,token,"8",ctrl.signal,fetch,version)).toBe("changed");
    expect(fetch).toHaveBeenCalledWith(pair.baseUrl+"/v1/changes/wait?since=8",expect.objectContaining({
      headers:expect.objectContaining({"X-TaskDock-Draft-Receipt-Version":version})}));
    const old:FetchLike=async()=>({ok:true,status:200,json:async()=>({changed:true})});
    expect(await waitForNovelChange(pair,token,"8",ctrl.signal,old,version)).toBe("receipt_unsupported");
  });
  it("Editor only accepts both private markers and never sends a global cursor",async()=>{
    const version="2".repeat(64),ctrl=new AbortController();
    const fetch:FetchLike=vi.fn(async()=>({ok:true,status:200,json:async()=>({changed:true,draftReceiptWatch:true,draftReceiptOnly:true})}));
    expect(await waitForNovelChange(pair,token,"0",ctrl.signal,fetch,version,true)).toBe("changed");
    expect(fetch).toHaveBeenCalledWith(pair.baseUrl+"/v1/changes/wait?since=0",expect.objectContaining({
      headers:expect.objectContaining({"X-TaskDock-Draft-Receipt-Version":version,"X-TaskDock-Draft-Receipt-Only":"1"})}));
    expect(await waitForNovelChange(pair,token,"47",ctrl.signal,fetch,version,true)).toBe("blocked");
    expect(await waitForNovelChange(pair,token,"0",ctrl.signal,fetch,undefined,true)).toBe("blocked");
    expect(fetch).toHaveBeenCalledTimes(1);
    const old:FetchLike=async()=>({ok:true,status:200,json:async()=>({changed:true,draftReceiptWatch:true})});
    expect(await waitForNovelChange(pair,token,"0",ctrl.signal,old,version,true)).toBe("receipt_unsupported");
    const invalid:FetchLike=async()=>({ok:true,status:200,json:async()=>({changed:true,draftReceiptWatch:true,draftReceiptOnly:true,cursor:99})});
    expect(await waitForNovelChange(pair,token,"0",ctrl.signal,invalid,version,true)).toBe("blocked");
  });  it("route abort cancels the held native operation and discards a late success",async()=>{
    const ctl=new AbortController();let release!:()=>void;let child:AbortSignal|undefined;
    const fetch:FetchLike=async(_url,init)=>{child=init.signal;await new Promise<void>(r=>{release=r;});return {ok:true,status:200,json:async()=>({changed:true})};};
    const result=waitForNovelChange(pair,token,"3",ctl.signal,fetch);
    ctl.abort();expect(child?.aborted).toBe(true);release();
    expect(await result).toBe("cancelled");
  });
});
