/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NovelExportSheet } from "../NovelExportSheet";

vi.mock("react-native",async()=>{
  const React=await import("react");
  const flatten=(style:any):Record<string,any>=>Array.isArray(style)?Object.assign({},...style.map(flatten)):style??{};
  return {
    View:(p:Record<string,any>)=>React.createElement("div",{"data-background":flatten(p.style).backgroundColor},p.children),
    Text:(p:Record<string,any>)=>React.createElement("span",{"data-color":flatten(p.style).color},p.children),
    ScrollView:(p:Record<string,any>)=>React.createElement("div",{"data-max-height":p.style?.maxHeight,"data-min-height":p.style?.minHeight,"data-shrink":p.style?.flexShrink},p.children),
    Pressable:(p:Record<string,any>)=>React.createElement("button",{"aria-label":p.accessibilityLabel,disabled:p.disabled,onClick:p.onPress},p.children),
    StyleSheet:{create:(v:unknown)=>v,hairlineWidth:1}, useWindowDimensions:()=>({width:300,height:320}),
  };
});
vi.mock("../BottomSheet",async()=>{const React=await import("react");return{BottomSheet:(p:Record<string,any>)=>p.visible?React.createElement("div",{role:"dialog"},p.children):null};});
vi.mock("../icons/AppIcon",()=>({AppIcon:()=>null}));
vi.mock("../../theme/ThemeProvider",()=>({useTheme:()=>({tokens:new Proxy({}, {get:(_target,key)=>String(key)})})}));
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const mounted:Array<{host:HTMLDivElement;root:ReturnType<typeof createRoot>}>=[];
afterEach(()=>{while(mounted.length){const{host,root}=mounted.pop()!;act(()=>root.unmount());host.remove();}});
const markdown=`# 测试作品

> 原文

想法：测试批注
`;
function mount(operation:"copy"|"share"|null=null){const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host),onCopy=vi.fn(),onShare=vi.fn();act(()=>root.render(React.createElement(NovelExportSheet,{visible:true,bookName:"测试作品",data:{markdown,chapters:1,totalRecords:5,excerpts:2,annotations:1,legacy:1,unknown:1,thoughts:1,empty:false},operation,onCopy,onShare,onClose:vi.fn()})));mounted.push({host,root});return{host,onCopy,onShare,copy:host.querySelector<HTMLButtonElement>('button[aria-label="复制 Markdown"]')!,share:host.querySelector<HTMLButtonElement>('button[aria-label="系统分享"]')!};}
it("小窗正文可缩小，统计分离摘录批注与历史、未知记录使用原有语义色，不更改预览内容",()=>{
  const {host,copy,share,onCopy,onShare}=mount();
  expect(host.querySelector('[data-max-height="64"][data-min-height="0"][data-shrink="1"]')).not.toBeNull();
  const labels=Array.from(host.querySelectorAll("span"));
  expect(labels.find(el=>el.textContent==="2 条摘录")?.getAttribute("data-color")).toBe("ok");
  expect(labels.find(el=>el.textContent==="1 条批注")?.getAttribute("data-color")).toBe("warn");
  expect(labels.find(el=>el.textContent==="1 条历史记录（类型推测）")?.getAttribute("data-color")).toBe("textSoft");
  expect(labels.find(el=>el.textContent==="1 条类型待核对")?.getAttribute("data-color")).toBe("textSoft");
  expect(labels.some(el=>el.textContent===markdown)).toBe(true);
  act(()=>copy.click());act(()=>share.click());expect(onCopy).toHaveBeenCalledOnce();expect(onShare).toHaveBeenCalledOnce();
});
it.each(["copy","share"] as const)("%s 原生动作进行时，两种出口都禁用并保留预览",operation=>{
  const {host,copy,share,onCopy,onShare}=mount(operation);
  expect(copy.disabled&&share.disabled).toBe(true);
  expect(host.textContent).toContain(operation==="copy"?"复制中…":"打开中…");
  expect(host.textContent).toContain("测试批注");act(()=>copy.click());act(()=>share.click());
  expect(onCopy).not.toHaveBeenCalled();expect(onShare).not.toHaveBeenCalled();
});
