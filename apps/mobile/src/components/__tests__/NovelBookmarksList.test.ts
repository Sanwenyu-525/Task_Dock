/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NovelBookmarksList } from "../NovelBookmarksList";

vi.mock("react-native", async()=>{
  const React=await import("react");
  return {
    View:(p:Record<string,any>)=>React.createElement("div",null,p.children),
    Text:(p:Record<string,any>)=>React.createElement("span",null,p.children),
    Pressable:(p:Record<string,any>)=>React.createElement("button",{"aria-label":p.accessibilityLabel,disabled:p.disabled,onClick:p.onPress},p.children),
    StyleSheet:{create:(v:unknown)=>v,hairlineWidth:1},
  };
});
vi.mock("../icons/AppIcon",async()=>{const React=await import("react");return{AppIcon:(p:{name:string})=>React.createElement("span",{"data-icon":p.name})};});
vi.mock("../../theme/ThemeProvider",()=>({useTheme:()=>({tokens:new Proxy({}, {get:()=>"#000"})})}));
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const mounted:Array<{host:HTMLDivElement;root:ReturnType<typeof createRoot>}>=[];
afterEach(()=>{while(mounted.length){const{host,root}=mounted.pop()!;act(()=>root.unmount());host.remove();}});
const entry={chapterId:"c2",chapterNo:2,chapterTitle:"靠岸",percent:0.37,percentText:"37%",savedAt:1};
function mount(busy=false){const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host),onJump=vi.fn(),onAskDelete=vi.fn();act(()=>root.render(React.createElement(NovelBookmarksList,{entries:[entry],now:2,busy,onJump,onAskDelete})));mounted.push({host,root});return{host,onJump,onAskDelete,buttons:Array.from(host.querySelectorAll("button"))};}
it("shows one reading position, a distinct bookmark icon and the shared auxiliary delete icon; hit areas map to distinct actions",()=>{
  const {host,buttons,onJump,onAskDelete}=mount();
  expect(host.textContent?.match(/37%/g)).toHaveLength(1);
  expect(host.querySelector('[data-icon="star"]')).not.toBeNull();
  expect(buttons[1].getAttribute("aria-label")).toBe("删除这条书签");
  expect(buttons[1].querySelector('[data-icon="delete"]')).not.toBeNull();
  act(()=>buttons[0].click());expect(onJump).toHaveBeenCalledWith(entry);expect(onAskDelete).not.toHaveBeenCalled();
  act(()=>buttons[1].click());expect(onAskDelete).toHaveBeenCalledWith(entry);expect(onJump).toHaveBeenCalledOnce();
});
it("while another bookmark operation is pending, both row actions are disabled",()=>{
  const {buttons,onJump,onAskDelete}=mount(true);
  expect(buttons.every(button=>button.disabled)).toBe(true);
  act(()=>buttons.forEach(button=>button.click()));expect(onJump).not.toHaveBeenCalled();expect(onAskDelete).not.toHaveBeenCalled();
});
