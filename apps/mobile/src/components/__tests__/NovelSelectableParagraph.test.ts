/* @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import React,{act,useState} from "react";
import {createRoot} from "react-dom/client";
import {NovelSelectableParagraph,type ParagraphSelectionRange} from "../NovelSelectableParagraph";
import type {NovelAnnotation} from "../../lib/novelAnnotations";

const fixture=vi.hoisted(()=>({
  available:true,point:vi.fn(),caret:vi.fn(),gestures:new Map<string,Record<string,unknown>>(),
}));
vi.mock("../../../modules/novel-text-layout",()=>({
  get nativeNovelTextLayoutAvailable(){return fixture.available},
  nativeNovelPoint:fixture.point,nativeNovelCaret:fixture.caret,
}));
vi.mock("../../theme/ThemeProvider",()=>({useTheme:()=>({tokens:new Proxy({},{get:(_target,key)=>String(key)})})}));
vi.mock("../icons/AppIcon",()=>({AppIcon:()=>null}));
vi.mock("react-native",async()=>{
  const React=await import("react");
  const geometry={measureInWindow:(cb:(x:number,y:number,w:number,h:number)=>void)=>cb(0,0,320,80)};
  const flatten=(style:any):Record<string,unknown>=>Array.isArray(style)?Object.assign({},...style.map(flatten)):style??{};
  const View=React.forwardRef((props:Record<string,unknown>,ref)=>{
    React.useImperativeHandle(ref,()=>geometry);
    if(typeof props.accessibilityLabel==="string")fixture.gestures.set(props.accessibilityLabel,props);
    const height=flatten(props.style).height;
    return React.createElement("div",{"aria-label":props.accessibilityLabel,"data-pointer-events":props.pointerEvents,"data-height":typeof height==="number"?String(height):undefined},props.children as React.ReactNode);
  });
  const Text=React.forwardRef((props:Record<string,unknown>,ref)=>{
    React.useImperativeHandle(ref,()=>geometry);
    React.useEffect(()=>{
      (props.onTextLayout as ((e:unknown)=>void)|undefined)?.({nativeEvent:{lines:[
        {text:"　　甲😀。",x:0,y:0,width:140,height:24},
        {text:"乙。",x:0,y:24,width:50,height:24},
      ]}});
    },[]);
    return React.createElement("span",{"aria-label":props.accessibilityLabel,"data-fill":flatten(props.style).backgroundColor},props.children as React.ReactNode);
  });
  return {View,Text,findNodeHandle:()=>1,StyleSheet:{create:(v:unknown)=>v,hairlineWidth:1},
    Pressable:(props:Record<string,unknown>)=>{
      if(typeof props.accessibilityLabel==="string")fixture.gestures.set(props.accessibilityLabel,props);
      React.useEffect(()=>{
        (props.onLayout as ((e:unknown)=>void)|undefined)?.({nativeEvent:{layout:{width:320,height:48}}});
      },[]);
      return React.createElement("button",{"aria-label":props.accessibilityLabel,onClick:props.onPress as ()=>void},props.children as React.ReactNode);
    }};
});

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let root:ReturnType<typeof createRoot>|null=null,host:HTMLDivElement|null=null;
const selected=vi.fn(),unavailable=vi.fn(),copy=vi.fn(),extract=vi.fn(),annotate=vi.fn(),start=vi.fn(),move=vi.fn(),end=vi.fn(),adjust=vi.fn();
const point=(offset:number)=>({offset,left:24,top:0,height:24,rootLeft:0,rootTop:0,width:320,textHeight:80});
function ReaderParagraph({text,annotations=[]}:{text:string;annotations?:readonly NovelAnnotation[]}){
  const [selection,setSelection]=useState<ParagraphSelectionRange|null>(null);
  const [exact,setExact]=useState(false);
  return React.createElement(NovelSelectableParagraph,{
    paragraph:text,paragraphIndex:0,paragraphStyle:{},annotations,markerContext:{content:text,paragraphIndex:0,mode:"reader"},
    activeSelection:selection,handleOffsets:selection?{start:selection.start,end:selection.end}:undefined,selectionExact:exact,
    onPressParagraph:()=>undefined,onClearSelection:()=>setSelection(null),
    onSelectionChange:(range,isExact)=>{selected(range,isExact);setSelection(range);setExact(!!isExact)},
    onCopySelection:copy,onExtractSelection:extract,onAnnotateSelection:annotate,
    onHandleStart:start,onHandleMove:move,onHandleEnd:end,onHandleAdjust:adjust,onSelectionUnavailable:unavailable,
  });
}
const event={nativeEvent:{pageX:60,pageY:12}};
async function flush(){await act(async()=>{await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,0))})}
async function mount(text="甲😀。乙。",annotations:readonly NovelAnnotation[]=[]){
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(React.createElement(ReaderParagraph,{text,annotations})));await flush();
}
const button=(label:string)=>host?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press=async(label:string)=>{const node=button(label);expect(node).not.toBeNull();await act(async()=>node!.click());await flush()};
const longPress=async()=>{
  const label=[...fixture.gestures.keys()].find(key=>key.startsWith("第 1 段，点击"))!;
  const gesture=fixture.gestures.get(label)!;
  await act(async()=>{(gesture.onPressIn as ()=>void)();(gesture.onLongPress as(e:unknown)=>void)(event);});
  await flush();await act(async()=>{(gesture.onPressOut as ()=>void)()});await flush();
};
beforeEach(()=>{
  fixture.available=true;fixture.point.mockReset();fixture.point.mockResolvedValue(point(3));
  fixture.caret.mockReset();fixture.caret.mockImplementation(async(_tag:number,_expected:string,offset:number)=>point(offset));
  fixture.gestures.clear();
  for(const spy of [selected,unavailable,copy,extract,annotate,start,move,end,adjust])spy.mockClear();
});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());host?.remove();root=null;host=null});

it("native exact selection reveals both actual handle responder surfaces and all three actions with same offsets",async()=>{
  await mount();await longPress();
  expect(selected).toHaveBeenCalledWith({start:0,end:4},true);
  expect(fixture.point).toHaveBeenCalledWith(1,"　　甲😀。乙。",60,12);
  const first=fixture.gestures.get("拖动选择起点")!,last=fixture.gestures.get("拖动选择终点")!;
  expect(first).toBeDefined();expect(last).toBeDefined();
  (first.onResponderGrant as(e:unknown)=>void)(event);
  (first.onResponderMove as(e:unknown)=>void)({nativeEvent:{pageX:90,pageY:35}});
  (first.onResponderRelease as()=>void)();
  (last.onAccessibilityAction as(e:unknown)=>void)({nativeEvent:{actionName:"decrement"}});
  expect(start).toHaveBeenCalledWith("start",0,60,12);
  expect(move).toHaveBeenCalledWith(90,35);expect(end).toHaveBeenCalledTimes(1);
  expect(adjust).toHaveBeenCalledWith("end",-1);
  await press("批注选中文字");await press("摘录选中文字");await press("复制选中文字");
  for(const spy of [annotate,extract,copy])expect(spy).toHaveBeenCalledWith(0,4);
  expect(host?.textContent).not.toContain("近似选字");
});

it("keeps the re-rendering text wrapper out of native hit testing so selection cannot steal the active press target",async()=>{
  await mount();
  const paragraph=host!.querySelector('button[aria-label^="第 1 段，点击"]');
  const wrapper=paragraph?.querySelector('div[data-pointer-events="none"]');
  expect(wrapper).not.toBeNull();
  expect(wrapper?.querySelector("span")).not.toBeNull();
  await longPress();
  expect(host!.querySelector('button[aria-label^="第 1 段，"] div[data-pointer-events="none"]')).not.toBeNull();
  expect(button("复制选中文字")).not.toBeNull();
});

it("reserves in-flow height so the selection menu stays inside the paragraph touch bounds on Android",async()=>{
  await mount();
  // 菜单只在选区出现后才渲染；未选中时不应有占位撑开段落。
  expect(host!.querySelector('div[data-height="30"]')).toBeNull();
  await longPress();
  expect(button("复制选中文字")).not.toBeNull();
  // 两行正文高 48，菜单 top=30、高 44，底边 74；占位 74 + 4 - 48 = 30，撑到菜单底部。
  const reserve=host!.querySelector('div[data-height="30"]');
  expect(reserve).not.toBeNull();
  expect(reserve?.getAttribute("data-pointer-events")).toBe("none");
  // 清除选区后占位移除，段落恢复原高度。
  const selectedParagraph=fixture.gestures.get("第 1 段，已选中 4 字，点按清除选区");
  expect(selectedParagraph).toBeDefined();
  await act(async()=>{(selectedParagraph!.onPressIn as ()=>void)();(selectedParagraph!.onPress as ()=>void)();});
  await flush();
  expect(button("复制选中文字")).toBeNull();
  expect(host!.querySelector('div[data-height="30"]')).toBeNull();
});

it("available bridge refuses missing or stale native geometry instead of pretending exact selection",async()=>{
  fixture.point.mockResolvedValueOnce(null);
  await mount();await longPress();
  expect(unavailable).toHaveBeenCalledTimes(1);expect(selected).not.toHaveBeenCalled();expect(button("批注选中文字")).toBeNull();
});

it("old native binary uses honest approximate fallback, not fabricated native success",async()=>{
  fixture.available=false;await mount();await longPress();
  expect(selected).toHaveBeenCalled();expect(selected.mock.calls[0]![1]).toBe(false);
  expect(host?.textContent).toContain("近似选字");
  expect(fixture.point).not.toHaveBeenCalled();
});

it("late native selection result can't bind to changed paragraph content",async()=>{
  let release!:(v:ReturnType<typeof point>)=>void;
  fixture.point.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}));
  await mount();
  const gesture=[...fixture.gestures.entries()].find(([key])=>key.startsWith("第 1 段，点击"))![1];
  await act(async()=>{(gesture.onPressIn as ()=>void)();(gesture.onLongPress as(e:unknown)=>void)(event)});
  await act(async()=>root!.render(React.createElement(ReaderParagraph,{text:"另一个正文。"})));
  await act(async()=>release(point(3)));await flush();
  expect(selected).not.toHaveBeenCalled();expect(button("批注选中文字")).toBeNull();
});

it("waits for the actual last native drag endpoint before showing copy and annotation actions",async()=>{
  await mount();
  const gesture=[...fixture.gestures.entries()].find(([key])=>key.startsWith("第 1 段，点击"))![1];
  await act(async()=>{(gesture.onPressIn as ()=>void)();(gesture.onLongPress as(e:unknown)=>void)(event)});
  await flush();
  expect(selected).toHaveBeenLastCalledWith({start:0,end:4},true);
  let release!:(v:ReturnType<typeof point>)=>void;
  fixture.point.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}));
  await act(async()=>{
    (gesture.onTouchMove as(e:unknown)=>void)({nativeEvent:{pageX:145,pageY:40}});
    (gesture.onPressOut as()=>void)();
  });
  expect(button("复制选中文字")).toBeNull();
  await act(async()=>release(point(8)));await flush();
  expect(selected).toHaveBeenLastCalledWith({start:1,end:6},true);
  await press("复制选中文字");
  expect(copy).toHaveBeenLastCalledWith(1,6);
});

it("does not lose a fast swipe before the first native long-press point resolves",async()=>{
  let release!:(v:ReturnType<typeof point>)=>void;
  fixture.point.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}));
  fixture.point.mockResolvedValueOnce(point(8));
  await mount();
  const gesture=[...fixture.gestures.entries()].find(([key])=>key.startsWith("第 1 段，点击"))![1];
  await act(async()=>{
    (gesture.onPressIn as ()=>void)();
    (gesture.onLongPress as(e:unknown)=>void)(event);
    (gesture.onTouchMove as(e:unknown)=>void)({nativeEvent:{pageX:145,pageY:40}});
    (gesture.onPressOut as()=>void)();
  });
  expect(button("复制选中文字")).toBeNull();
  await act(async()=>release(point(3)));await flush();
  expect(fixture.point).toHaveBeenLastCalledWith(1,"　　甲😀。乙。",145,40);
  expect(selected).toHaveBeenLastCalledWith({start:1,end:6},true);
  await press("摘录选中文字");
  expect(extract).toHaveBeenLastCalledWith(1,6);
});

it("actual paragraph rendering uses explicit green excerpt, amber annotation and neutral unknown spans; a legacy record is labeled historical",async()=>{
  await mount("甲乙丙丁。",[{excerpt:"甲",note:"摘录附记",kind:"excerpt",savedAt:1},
    {excerpt:"乙",note:"实际批注",kind:"annotation",savedAt:2},{excerpt:"丙",note:"不可辨类型",kindUnverified:true,savedAt:3},
    {excerpt:"丁",note:"历史附记",savedAt:4}]);
  const spans=Array.from(host!.querySelectorAll('span[data-fill]'));
  expect(spans.find(el=>el.textContent==="甲")?.getAttribute("data-fill")).toBe("okSoft");
  expect(spans.find(el=>el.textContent==="乙")?.getAttribute("data-fill")).toBe("warnSoft");
  expect(spans.find(el=>el.textContent==="丙")?.getAttribute("data-fill")).toBe("track");
  expect(spans.find(el=>el.textContent==="丁")?.getAttribute("data-fill")).toBe("warnSoft");
  expect(button("第 1 段，已有1 条摘录 · 1 条批注 · 1 条历史记录（类型推测） · 1 条类型待核对，点击摘录或写想法")).not.toBeNull();
});
