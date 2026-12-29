/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmSheet } from "../ConfirmSheet";

vi.mock("react-native", async () => {
  const React = await import("react");
  return {
    View: (p: Record<string, any>) => React.createElement("div", null, p.children),
    Text: (p: Record<string, any>) => React.createElement("span", null, p.children),
    ActivityIndicator: () => React.createElement("span", { "aria-label": "正在处理" }),
    StyleSheet: { create: (value: unknown) => value },
  };
});
vi.mock("../BottomSheet", async () => {
  const React = await import("react");
  return { BottomSheet: (p: Record<string, any>) => p.visible ? React.createElement("div", { role: "dialog", "aria-label": p.accessibilityLabel }, p.children) : null };
});
vi.mock("../PressableScale", async () => {
  const React = await import("react");
  return { PressableScale: (p: Record<string, any>) => React.createElement("button", { "aria-label": p.accessibilityLabel, disabled: p.disabled, onClick: p.onPress }, p.children) };
});
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{host:HTMLDivElement;root:ReturnType<typeof createRoot>}> = [];
afterEach(()=>{while(mounted.length){const {host,root}=mounted.pop()!;act(()=>root.unmount());host.remove();}});
function mount(overrides: Partial<React.ComponentProps<typeof ConfirmSheet>> = {}) {
  const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host);
  const onConfirm=vi.fn(), onRequestClose=vi.fn();
  act(()=>root.render(React.createElement(ConfirmSheet,{visible:true,title:"删除这条记录？",message:"记录将被删除。",
    confirmLabel:"删除记录",onConfirm,onRequestClose,accessibilityLabel:"删除确认",...overrides})));
  mounted.push({host,root});
  return {host,onConfirm,onRequestClose,buttons:Array.from(host.querySelectorAll("button"))};
}
it.each(["取消", "保留", "保留草稿"])("公共确认按视觉/无障碍遍历顺序先主操作、右侧%s；两操作语义不变", cancelLabel=>{
  const {buttons,onConfirm,onRequestClose}=mount({cancelLabel});
  expect(buttons.map(b=>b.getAttribute("aria-label"))).toEqual(["删除记录",cancelLabel]);
  act(()=>buttons[1].click());expect(onRequestClose).toHaveBeenCalledOnce();expect(onConfirm).not.toHaveBeenCalled();
  act(()=>buttons[0].click());expect(onConfirm).toHaveBeenCalledOnce();
});
it("busy不允许任何重复写入或取消，同时保持右侧取消按钮的位置",()=>{
  const {buttons,onConfirm,onRequestClose,host}=mount({busy:true});
  expect(buttons.map(b=>b.getAttribute("aria-label"))).toEqual(["删除记录","取消"]);
  expect(buttons.every(button=>button.disabled)).toBe(true);
  expect(host.querySelector('[aria-label="正在处理"]')).not.toBeNull();
  for(const button of buttons) act(()=>button.click());
  expect(onConfirm).not.toHaveBeenCalled();expect(onRequestClose).not.toHaveBeenCalled();
});
