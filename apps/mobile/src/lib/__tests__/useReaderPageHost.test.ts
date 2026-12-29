/* @vitest-environment jsdom */
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import React,{act} from "react";
import {createRoot} from "react-dom/client";
import {useReaderPageHost} from "../useReaderPageHost";
import {makeReaderPageTurn,readerPageSurface,type NovelPageMode} from "../novelPageInteraction";
import type {ReaderMeasuredLayout} from "../novelPagination";

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const clear={selection:false,search:false,readAloud:false,overlay:false};
let root:ReturnType<typeof createRoot>,host:HTMLDivElement;
let current:ReturnType<typeof useReaderPageHost>;
let nativeY=0, allowMovement=true;
const commit=vi.fn(), writes=vi.fn(), read=vi.fn(), unconfirmed=vi.fn();
function layout(sourceKey:string,generation:string):ReaderMeasuredLayout{
  const paragraphs=["甲乙","丙丁","戊己"];
  return {sourceKey,generation,paragraphs,viewport:{width:300,height:90},contentHeight:242,decorations:[],
    measuredParagraphs:paragraphs.map((text,paragraphIndex)=>({sourceKey,generation,paragraphIndex,displayText:text,indent:"",
      lines:[{start:0,end:text.length,top:paragraphIndex*80,bottom:paragraphIndex*80+70,exactBoundaries:true}]}))};
}
function Reader({sourceKey="A",generation="g1",mode="slide",blockers=clear}:{sourceKey?:string;generation?:string;mode?:NovelPageMode;blockers?:typeof clear}){
  current=useReaderPageHost({sourceKey,generation,mode,blockers,
    measure:async()=>layout(sourceKey,generation),
    getOffset:()=>nativeY,
    scrollTo:top=>{writes(top);if(allowMovement)nativeY=top;return true},
    readOffset:async()=>{read(nativeY);return nativeY},
    onCommit:commit,
    onUnconfirmed:unconfirmed,
  });
  return null;
}
const tick=async(ms=500)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms)})};
const render=async(props:React.ComponentProps<typeof Reader>={})=>{await act(async()=>root.render(React.createElement(Reader,props)))};
function turn(mode:NovelPageMode="slide"){
  return makeReaderPageTurn(readerPageSurface({mode,plan:current.plan,anchor:current.anchor,observedTop:current.observedTop,
    activeSourceKey:"A",activeGeneration:"g1",blockers:clear,reduceMotion:false,curlAvailable:mode==="curl"}),1)!;
}
beforeEach(()=>{vi.useFakeTimers();nativeY=0;allowMovement=true;commit.mockClear();writes.mockClear();read.mockClear();unconfirmed.mockClear();
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.useRealTimers()});

it("滑动/无动画仅在真实native offset匹配后确认；失败回退、不写目标",async()=>{
  await render();await tick();
  expect(current.plan?.status).toBe("ready");expect(commit).toHaveBeenCalledExactlyOnceWith(0);
  const request=turn();expect(request).not.toBeNull();commit.mockClear();
  allowMovement=false;
  let result:Awaited<ReturnType<typeof current.onPageTurn>>|undefined;
  await act(async()=>{void current.onPageTurn(request,new AbortController().signal).then(v=>{result=v})});
  expect(current.observesWithoutCommit()).toBe(true);
  await tick(100);
  expect(commit).not.toHaveBeenCalled();
  nativeY=request.toTop;
  await tick(100);
  expect(result?.observedTop).toBe(request.toTop);expect(commit).toHaveBeenCalledExactlyOnceWith(request.toTop);
  expect(current.observedTop).toBe(request.toTop);
});

it("拟真真实目标暂存不更新任何进度；取消恢复原offset、提交恰好一次",async()=>{
  await render({mode:"curl"});await tick();commit.mockClear();
  const request=turn("curl");expect(request).not.toBeNull();
  const signal=new AbortController().signal;
  let staged:Awaited<ReturnType<typeof current.stageCurl>>|undefined;
  await act(async()=>{void current.stageCurl(request,signal).then(v=>{staged=v})});await tick(100);
  expect(staged?.observedTop).toBe(request.toTop);expect(current.isStaging()).toBe(true);
  expect(current.observesWithoutCommit()).toBe(true);expect(current.observedTop).toBe(request.fromTop);expect(commit).not.toHaveBeenCalled();
  let canceled:Awaited<ReturnType<typeof current.finishCurl>>|undefined;
  await act(async()=>{void current.finishCurl(request,"cancel",signal).then(v=>{canceled=v})});await tick(100);
  expect(canceled?.observedTop).toBe(request.fromTop);expect(nativeY).toBe(request.fromTop);
  expect(current.isStaging()).toBe(false);expect(commit).not.toHaveBeenCalled();
  await act(async()=>{void current.stageCurl(request,signal)});await tick(100);
  await act(async()=>{await current.finishCurl(request,"commit",signal)});
  expect(commit).toHaveBeenCalledExactlyOnceWith(request.toTop);expect(current.observedTop).toBe(request.toTop);
  expect(await current.finishCurl(request,"commit",signal)).toBeNull();expect(commit).toHaveBeenCalledTimes(1);
});

it("来源切换时旧拟真事务不可恢复到新章或写旧进度",async()=>{
  await render({mode:"curl"});await tick();commit.mockClear();
  const request=turn("curl"),signal=new AbortController().signal;
  await act(async()=>{void current.stageCurl(request,signal)});await tick(100);
  expect(current.isStaging()).toBe(true);
  nativeY=0;await render({sourceKey:"B",generation:"g2",mode:"curl"});await tick();
  expect(current.isStaging()).toBe(false);writes.mockClear();commit.mockClear();
  expect(await current.finishCurl(request,"cancel",signal)).toBeNull();
  expect(writes).not.toHaveBeenCalled();expect(commit).not.toHaveBeenCalled();
});

it("字号/旋屏重排在设置期间保留原文锚点；搜索/朗读阻塞时不允许翻页",async()=>{
  await render();await tick();
  const request=turn();
  await act(async()=>{void current.onPageTurn(request,new AbortController().signal)});await tick(100);
  const original=current.anchor;
  await render({generation:"g2",blockers:{...clear,overlay:true}});await tick();
  expect(await current.onPageTurn(request,new AbortController().signal)).toBeNull();
  await render({generation:"g3"});await tick();
  expect(current.anchor).toEqual(original);
  await render({generation:"g3",blockers:{...clear,readAloud:true}});
  expect(makeReaderPageTurn(readerPageSurface({mode:"slide",plan:current.plan,anchor:current.anchor,observedTop:current.observedTop,
    activeSourceKey:"A",activeGeneration:"g3",blockers:{...clear,readAloud:true},reduceMotion:false}),1)).toBeNull();
});

it("同源布局变更期间拟真目标为speculative，重排返回原锚点且不产生新进度",async()=>{
  await render({mode:"curl"});await tick();commit.mockClear();
  const request=turn("curl"),signal=new AbortController().signal;
  await act(async()=>{void current.stageCurl(request,signal)});await tick(100);
  expect(nativeY).toBe(request.toTop);
  await render({mode:"curl",generation:"g2"});await tick();
  expect(nativeY).toBe(request.fromTop);
  expect(current.anchor).toEqual({sourceKey:"A",kind:"chapterStart"});
  expect(current.observesWithoutCommit()).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  expect(await current.finishCurl(request,"commit",signal)).toBeNull();
});

it("原生起点已经被外部移动，未发动stage不回滚覆盖该实际位置",async()=>{
  await render({mode:"curl"});await tick();commit.mockClear();writes.mockClear();
  const request=turn("curl"),signal=new AbortController().signal;
  nativeY=request.fromTop+17;
  expect(await current.stageCurl(request,signal)).toBeNull();
  await act(async()=>{expect(await current.finishCurl(request,"cancel",signal)).toBeNull()});
  expect(nativeY).toBe(request.fromTop+17);expect(writes).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it("回滚并未恢复真实native offset时降级且保护原进度直至用户主动重新定位",async()=>{
  await render({mode:"curl"});await tick();commit.mockClear();
  const request=turn("curl"),signal=new AbortController().signal;
  await act(async()=>{void current.stageCurl(request,signal)});await tick(100);
  expect(nativeY).toBe(request.toTop);
  allowMovement=false;
  let result:Awaited<ReturnType<typeof current.finishCurl>>|undefined;
  await act(async()=>{void current.finishCurl(request,"cancel",signal).then(v=>{result=v})});await tick(600);
  expect(result).toBeNull();expect(current.plan?.status).toBe("scroll");
  expect(current.observesWithoutCommit()).toBe(true);expect(commit).not.toHaveBeenCalled();expect(unconfirmed).toHaveBeenCalledTimes(1);
  act(()=>current.clearAnchorForManualLocate());
  expect(current.observesWithoutCommit()).toBe(false);
});
it("手指正在滚动时取消旧重排，松手和惯性停止后按真实位置重新分页",async()=>{
  await render();await tick();
  const request=turn();
  await act(async()=>{void current.onPageTurn(request,new AbortController().signal)});await tick(100);
  expect(nativeY).toBe(request.toTop);expect(nativeY).toBeGreaterThan(0);
  commit.mockClear();writes.mockClear();
  // A same-source generation change prepares to retain the old page anchor.
  await render({generation:"g2"});
  expect(current.observesWithoutCommit()).toBe(true);
  act(()=>current.clearAnchorForManualLocate(true));
  expect(current.observesWithoutCommit()).toBe(false);
  nativeY=0;act(()=>current.notifyNativeScroll(nativeY));
  await tick(600); // finger can stay down well past layout/settle time
  expect(writes).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(nativeY).toBe(0);
  act(()=>current.endManualScroll());
  await tick(100);nativeY=0;act(()=>current.notifyNativeScroll(nativeY)); // momentum
  await tick(100);
  expect(writes).not.toHaveBeenCalled();
  await tick(200); // quiet interval fires; let the effect start its measurement timers
  await tick(500);
  expect(current.plan?.status).toBe("ready");
  expect(current.anchor).toEqual({sourceKey:"A",kind:"chapterStart"});
  expect(current.observedTop).toBe(0);
  expect(commit).toHaveBeenCalledExactlyOnceWith(0);
  expect(writes).not.toHaveBeenCalledWith(request.toTop);
});

it("等待惯性停止期间换书：旧手势定时器不能拖回旧章或阻止新章排版",async()=>{
  await render();await tick();
  act(()=>current.clearAnchorForManualLocate(true));
  nativeY=80;act(()=>current.notifyNativeScroll(nativeY));
  act(()=>current.endManualScroll());
  await tick(50);
  nativeY=0;commit.mockClear();writes.mockClear();
  await render({sourceKey:"B",generation:"b1"});await tick(700);
  expect(current.plan?.status).toBe("ready");
  expect(current.anchor).toEqual({sourceKey:"B",kind:"chapterStart"});
  expect(commit).toHaveBeenCalledExactlyOnceWith(0);
  expect(writes).not.toHaveBeenCalledWith(80);
});
