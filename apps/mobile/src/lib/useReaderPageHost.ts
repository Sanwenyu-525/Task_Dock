import { useCallback, useEffect, useRef, useState } from "react";
import { buildReaderPagePlan, pageForReaderAnchor, readerAnchorAtScrollY, type ReaderMeasuredLayout, type ReaderPaginationResult, type ReaderSourceAnchor } from "./novelPagination";
import { pageInteractionBlocked, type NovelPageMode, type PageInteractionBlockers, type ReaderPageTurn } from "./novelPageInteraction";
import type { ReaderCurlIntent } from "./novelCurlTransaction";
import type { ReaderPageTurnObservation } from "../components/NovelPageViewport";

interface Input {
  sourceKey:string;
  generation:string;
  mode:NovelPageMode;
  blockers:PageInteractionBlockers;
  measure:()=>Promise<ReaderMeasuredLayout|null>;
  scrollTo:(top:number)=>boolean;
  readOffset:()=>Promise<number|null>;
  onCommit:(top:number)=>void;
  onUnconfirmed:()=>void;
  getOffset:()=>number;
}
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const near=(a:number,b:number)=>Math.abs(a-b)<=1;
const MANUAL_SCROLL_SETTLE_MS=180;

/** All page positions are native readbacks. The initial scroll and a speculative
 * turn never update the existing reading session until source/generation match. */
export function useReaderPageHost(input:Input){
  const live=useRef(input);live.current=input;
  const [plan,setPlan]=useState<ReaderPaginationResult|null>(null);
  const [anchor,setAnchor]=useState<ReaderSourceAnchor|null>(null);
  const [observedTop,setObservedTop]=useState<number|null>(null);
  const current=useRef({plan,anchor,observedTop});current.current={plan,anchor,observedTop};
  const retainedAnchor=useRef<ReaderSourceAnchor|null>(null);
  const lastConfirmed=useRef<number|null>(null);
  const externalOffset=useRef<number|null>(null);
  const [realign,setRealign]=useState(0);
  const manualLocate=useRef<{sourceKey:string;dragging:boolean;timer:ReturnType<typeof setTimeout>|null}|null>(null);
  const finishManualLocate=useCallback(()=>{
    const hold=manualLocate.current;
    if(!hold || hold.dragging)return;
    if(hold.timer)clearTimeout(hold.timer);
    hold.timer=setTimeout(()=>{
      if(manualLocate.current!==hold)return;
      manualLocate.current=null;
      if(live.current.sourceKey===hold.sourceKey && live.current.mode!=="scroll")setRealign(n=>n+1);
    },MANUAL_SCROLL_SETTLE_MS);
  },[]);
  useEffect(()=>()=>{if(manualLocate.current?.timer)clearTimeout(manualLocate.current.timer);manualLocate.current=null;},[]);
  const pending=useRef<{sourceKey:string;generation:string;serial:number}|null>(null);
  const serial=useRef(0);
  const staged=useRef<{turn:ReaderPageTurn;request:{sourceKey:string;generation:string;serial:number};didMove:boolean}|null>(null);
  const protection=useRef<{sourceKey:string;anchor:ReaderSourceAnchor}|null>(null);
  const blocked=pageInteractionBlocked(input.blockers);
  const wasBlocked=useRef(false);
  const isLive=(sourceKey:string,generation:string)=>live.current.sourceKey===sourceKey && live.current.generation===generation &&
    live.current.mode!=="scroll" && !pageInteractionBlocked(live.current.blockers);
  const measureReady=async(request:{sourceKey:string;generation:string;serial:number},valid:()=>boolean)=>{
    for(let attempt=0;attempt<3;attempt++){
      if(!valid())return null;
      const measured=await live.current.measure();
      if(!valid())return null;
      if(measured && measured.sourceKey===request.sourceKey && measured.generation===request.generation)return buildReaderPagePlan(measured);
      await delay(100);
    }
    return null;
  };
  const align=async(top:number,valid:()=>boolean,onMove?:()=>void):Promise<number|null>=>{
    if(!valid())return null;
    const before=await live.current.readOffset();
    if(!valid())return null;
    if(before!==null && near(before,top))return before;
    onMove?.();
    if(!live.current.scrollTo(top))return null;
    for(let n=0;n<12;n++){
      await delay(35);
      if(!valid())return null;
      const actual=await live.current.readOffset();
      if(!valid())return null;
      if(actual!==null&&near(actual,top))return actual;
    }
    return null;
  };
  useEffect(()=>{
    const old=current.current;
    if(manualLocate.current && (manualLocate.current.sourceKey!==input.sourceKey || input.mode==="scroll")){
      if(manualLocate.current.timer)clearTimeout(manualLocate.current.timer);
      manualLocate.current=null;
    }
    // Pending native measurements must not override a user's real scroll.
    // A quiet interval (including momentum scroll events) restarts alignment.
    if(manualLocate.current?.sourceKey===input.sourceKey)return;
    if(protection.current && protection.current.sourceKey!==input.sourceKey)protection.current=null;
    if(staged.current){
      const stage=staged.current;
      if(stage.turn.sourceKey===input.sourceKey && stage.turn.generation===input.generation)return;
      if(pending.current===stage.request)pending.current=null;
      staged.current=null;
    }
    if(input.mode!=="scroll" && blocked){
      if(!protection.current && (input.blockers.selection||input.blockers.search||input.blockers.readAloud)) retainedAnchor.current=null;
      else if(!wasBlocked.current && old.plan?.status==="ready" && old.plan.sourceKey===input.sourceKey)
        retainedAnchor.current=old.anchor??readerAnchorAtScrollY(old.plan,input.getOffset());
      wasBlocked.current=true;pending.current=null;serial.current++;return;
    }
    if(input.mode==="scroll"){
      // Search/selection/read-aloud may intentionally move the live viewport;
      // on resumption derive its new source anchor, not a stale page number.
      if(old.plan?.status==="ready" && old.plan.sourceKey===input.sourceKey)
        retainedAnchor.current=readerAnchorAtScrollY(old.plan,input.getOffset());
      pending.current=null;serial.current++;
      if(protection.current)live.current.onUnconfirmed();
      setPlan(null);setAnchor(null);setObservedTop(null);return;
    }
    const sourceKey=input.sourceKey,generation=input.generation;
    const request={sourceKey,generation,serial:++serial.current};
    pending.current=request;
    const valid=()=>pending.current===request && isLive(sourceKey,generation);
    const resumed=wasBlocked.current || externalOffset.current!==null;wasBlocked.current=false;externalOffset.current=null;
    const recovery=protection.current?.sourceKey===sourceKey?protection.current:null;
    const keep=recovery?.anchor ?? (!resumed && old.plan?.status==="ready" && old.plan.sourceKey===sourceKey ?
      old.anchor??readerAnchorAtScrollY(old.plan,input.getOffset()) : retainedAnchor.current?.sourceKey===sourceKey ? retainedAnchor.current:null);
    if(keep)retainedAnchor.current=keep;
    setPlan(null);setAnchor(null);setObservedTop(null);
    void (async()=>{
      await delay(90);
      const next=await measureReady(request,valid);
      if(!valid())return;
      if(!next || next.status!=="ready"){
        setPlan(next??{status:"scroll",reason:"incomplete-measurement"});
        pending.current=null;if(recovery)live.current.onUnconfirmed();return;
      }
      const nativeY=await live.current.readOffset();
      if(!valid())return;
      const targetAnchor=keep??(nativeY===null?null:readerAnchorAtScrollY(next,nativeY));
      const index=targetAnchor?pageForReaderAnchor(next,targetAnchor):null;
      if(index===null){pending.current=null;setPlan({status:"scroll",reason:"invalid-layout"});if(recovery)live.current.onUnconfirmed();return}
      // Publish the ready plan first so the native ScrollView can add tail padding.
      setPlan(next);setAnchor(targetAnchor);
      await delay(90);
      const actual=await align(next.pages[index].top,valid,()=>{if(!protection.current && targetAnchor)protection.current={sourceKey,anchor:targetAnchor}});
      if(!valid())return;
      pending.current=null;
      if(actual===null){setPlan({status:"scroll",reason:"invalid-layout"});setAnchor(null);if(protection.current)live.current.onUnconfirmed();return}
      retainedAnchor.current=targetAnchor;
      lastConfirmed.current=actual;setObservedTop(actual);
      protection.current=null;
      if(!recovery)live.current.onCommit(actual);
    })().catch(()=>{if(valid()){pending.current=null;setPlan({status:"scroll",reason:"invalid-layout"});if(recovery)live.current.onUnconfirmed();}});
    return()=>{if(pending.current===request)pending.current=null;serial.current++};
    // Functions are passed through the live ref, and all material layout changes
    // have their own generation. Re-rendering a progress badge is not a reflow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[input.sourceKey,input.generation,input.mode,blocked,realign]);

  const onPageTurn=useCallback(async(turn:ReaderPageTurn,signal:AbortSignal):Promise<ReaderPageTurnObservation|null>=>{
    const active=current.current;
    if(signal.aborted || pending.current || !isLive(turn.sourceKey,turn.generation) ||
       protection.current!==null || active.plan?.status!=="ready" || active.plan.sourceKey!==turn.sourceKey ||
       active.plan.generation!==turn.generation || !active.anchor || active.observedTop===null ||
       !near(active.observedTop,turn.fromTop) || pageForReaderAnchor(active.plan,active.anchor)!==turn.fromIndex ||
       active.plan.pages[turn.toIndex]?.top!==turn.toTop || live.current.mode!==turn.requestedMode)return null;
    const request={sourceKey:turn.sourceKey,generation:turn.generation,serial:++serial.current};
    pending.current=request;
    const valid=()=>pending.current===request && !signal.aborted && isLive(turn.sourceKey,turn.generation);
    const stillSame=()=>pending.current===request && isLive(turn.sourceKey,turn.generation);
    try{
      let didMove=false;
      const actual=await align(turn.toTop,valid,()=>{didMove=true;protection.current={sourceKey:turn.sourceKey,anchor:active.anchor!}});
      if(actual===null || !valid()){
        // Failed/cancelled turn may already have moved native content. Restore
        // only the same source/layout, never overwrite an externally moved
        // position when we never issued a scroll.
        if(didMove&&stillSame()){
          const restored=await align(turn.fromTop,stillSame);
          if(restored!==null&&stillSame()){protection.current=null;lastConfirmed.current=restored;setObservedTop(restored);}
          else if(stillSame()){setPlan({status:"scroll",reason:"invalid-layout"});setObservedTop(null);live.current.onUnconfirmed();}
        }
        return null;
      }
      protection.current=null;
      retainedAnchor.current=turn.anchor;
      setAnchor(turn.anchor);lastConfirmed.current=actual;setObservedTop(actual);
      live.current.onCommit(actual);
      return {sourceKey:turn.sourceKey,generation:turn.generation,observedTop:actual};
    }finally{if(pending.current===request)pending.current=null}
  },[]);
  const stageCurl=useCallback(async(turn:ReaderPageTurn,signal:AbortSignal):Promise<ReaderPageTurnObservation|null>=>{
    const active=current.current;
    if(signal.aborted || staged.current || pending.current || turn.effectiveMode!=="curl" ||
       !isLive(turn.sourceKey,turn.generation) || live.current.mode!=="curl" ||
       protection.current!==null || active.plan?.status!=="ready" || active.plan.sourceKey!==turn.sourceKey || active.plan.generation!==turn.generation ||
       !active.anchor || active.observedTop===null || !near(active.observedTop,turn.fromTop) ||
       pageForReaderAnchor(active.plan,active.anchor)!==turn.fromIndex || active.plan.pages[turn.toIndex]?.top!==turn.toTop)return null;
    const request={sourceKey:turn.sourceKey,generation:turn.generation,serial:++serial.current};
    const transaction={turn,request,didMove:false};staged.current=transaction;pending.current=request;
    const valid=()=>staged.current===transaction && pending.current===request && !signal.aborted && isLive(turn.sourceKey,turn.generation);
    const from=await live.current.readOffset();
    if(!valid()||from===null||!near(from,turn.fromTop))return null;
    const actual=await align(turn.toTop,valid,()=>{transaction.didMove=true;protection.current={sourceKey:turn.sourceKey,anchor:active.anchor!}});
    return actual===null||!valid()?null:{sourceKey:turn.sourceKey,generation:turn.generation,observedTop:actual};
  },[]);
  const finishCurl=useCallback(async(turn:ReaderPageTurn,intent:ReaderCurlIntent,signal:AbortSignal):Promise<ReaderPageTurnObservation|null>=>{
    const transaction=staged.current;
    if(!transaction || transaction.turn!==turn)return null;
    const same=()=>staged.current===transaction && pending.current===transaction.request &&
      live.current.sourceKey===turn.sourceKey && live.current.generation===turn.generation;
    const valid=()=>same()&&!signal.aborted;
    let actual:number|null=null;
    let committed=false;
    try{
      if(!valid())return null;
      if(intent==="cancel"){
        actual=transaction.didMove?await align(turn.fromTop,valid):await live.current.readOffset();
        if(actual!==null&&valid()&&near(actual,turn.fromTop)){protection.current=null;lastConfirmed.current=actual;setObservedTop(actual);}
        else actual=null;
      }else{
        if(!isLive(turn.sourceKey,turn.generation) || live.current.mode!=="curl")return null;
        actual=await live.current.readOffset();
        if(!valid() || !isLive(turn.sourceKey,turn.generation) || actual===null || !near(actual,turn.toTop))return null;
        committed=true;
        retainedAnchor.current=turn.anchor;lastConfirmed.current=actual;
        setAnchor(turn.anchor);setObservedTop(actual);
        // Native target proof is accepted synchronously; clear staging only
        // at this exact commit boundary before the existing progress write.
        staged.current=null;pending.current=null;protection.current=null;
        live.current.onCommit(actual);
        return {sourceKey:turn.sourceKey,generation:turn.generation,observedTop:actual};
      }
      return actual===null||!valid()?null:{sourceKey:turn.sourceKey,generation:turn.generation,observedTop:actual};
    }finally{
      if(same()){
        if(!committed && (intent==="commit" || actual===null || !near(actual,turn.fromTop))){
          // Ambiguous/failed cleanup cannot advertise the old clipped page.
          setPlan({status:"scroll",reason:"invalid-layout"});setObservedTop(null);
          if(transaction.didMove)live.current.onUnconfirmed();
        }
        staged.current=null;pending.current=null;
      }
    }
  },[]);
  const isStaging=useCallback(()=>staged.current!==null,[]);
  const observesWithoutCommit=useCallback(()=>pending.current?.sourceKey===live.current.sourceKey || protection.current?.sourceKey===live.current.sourceKey,[]);
  const clearAnchorForManualLocate=useCallback((dragging=false)=>{
    if(staged.current)return;
    protection.current=null;retainedAnchor.current=null;externalOffset.current=0;
    // The native ScrollView explicitly allows movement while pagination is
    // preparing. Invalidate captured anchor/measurement promises immediately.
    pending.current=null;serial.current++;
    const props=live.current;
    if(props.mode==="scroll")return;
    if(manualLocate.current?.timer)clearTimeout(manualLocate.current.timer);
    manualLocate.current={sourceKey:props.sourceKey,dragging,timer:null};
    setPlan(null);setAnchor(null);setObservedTop(null);
    finishManualLocate();
  },[finishManualLocate]);
  const endManualScroll=useCallback(()=>{
    if(!manualLocate.current)return;
    manualLocate.current.dragging=false;
    finishManualLocate();
  },[finishManualLocate]);
  const notifyNativeScroll=useCallback((top:number)=>{
    const props=live.current,active=current.current;
    if(props.mode==="scroll"){if(!props.blockers.overlay)retainedAnchor.current=null;return}
    if(manualLocate.current?.sourceKey===props.sourceKey){
      if(Number.isFinite(top)){externalOffset.current=top;finishManualLocate();}
      return;
    }
    if(pending.current || pageInteractionBlocked(props.blockers) ||
        active.plan?.status!=="ready" || active.plan.sourceKey!==props.sourceKey ||
        active.plan.generation!==props.generation || !Number.isFinite(top) ||
        (lastConfirmed.current!==null && near(top,lastConfirmed.current)))return;
    externalOffset.current=top;retainedAnchor.current=null;setRealign(n=>n+1);
  },[finishManualLocate]);
  return {plan,anchor,observedTop,onPageTurn,observesWithoutCommit,notifyNativeScroll,clearAnchorForManualLocate,endManualScroll,stageCurl,finishCurl,isStaging};
}
