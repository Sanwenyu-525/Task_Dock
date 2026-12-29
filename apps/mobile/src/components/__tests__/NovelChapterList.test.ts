/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NovelChapterList } from "../NovelChapterList";

const layout = vi.hoisted(() => ({ views: [] as Array<(event: any) => void>, row: undefined as ((event: any) => void) | undefined }));
vi.mock("react-native", async () => {
  const React = await import("react");
  return {
    View: (props: Record<string, any>) => { if (props.onLayout) layout.views.push(props.onLayout); return React.createElement("div", null, props.children); },
    Text: (props: Record<string, any>) => React.createElement("span",null,props.children),
    Pressable: (props: Record<string, any>) => {
      if (props.onLayout) layout.row = props.onLayout;
      return React.createElement("button", {"aria-label":props.accessibilityLabel,onClick:props.onPress},props.children);
    },
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
  };
});
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{root:ReturnType<typeof createRoot>;host:HTMLDivElement}>=[];
afterEach(()=>{while(mounted.length){const {root,host}=mounted.pop()!;act(()=>root.unmount());host.remove();}layout.views=[];layout.row=undefined;});

it("reports the measured current chapter's true position across nested volume and list containers, and reuses normal click behavior", () => {
  const onCurrentChapterLayout=vi.fn(), onOpen=vi.fn();
  const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host);
  act(()=>root.render(React.createElement(NovelChapterList,{
    volumes:[{id:"v1",title:"卷一",sortOrder:1},{id:"v2",title:"卷二",sortOrder:2}],
    chapters:[{id:"c1",volumeId:"v1",title:"前文",sortOrder:1,wordCount:20,updatedAt:1},
      {id:"c2",volumeId:"v2",title:"上一章",sortOrder:1,wordCount:20,updatedAt:1},
      {id:"c3",volumeId:"v2",title:"当前正文",sortOrder:2,wordCount:20,updatedAt:1}],
    currentId:"c3",compact:true,onOpen,onCurrentChapterLayout,
  })));
  mounted.push({root,host});
  const evt=(y:number,height=46)=>({nativeEvent:{layout:{x:0,y,width:300,height}}});
  expect(layout.views).toHaveLength(3);expect(layout.row).toBeDefined();
  // Native layout completion order is not guaranteed: row first, then card,
  // then root, then its volume section. No partial offset may be published.
  layout.row?.(evt(46)); layout.views[2](evt(22,100));layout.views[0](evt(2,500));
  expect(onCurrentChapterLayout).not.toHaveBeenCalled();
  layout.views[1](evt(180,200));
  expect(onCurrentChapterLayout).toHaveBeenCalledWith(250,46);
  const current = Array.from(host.querySelectorAll("button")).find(el=>el.getAttribute("aria-label")?.includes("当前正文"));
  act(()=>current?.click());expect(onOpen).toHaveBeenCalledWith("c3");
});
