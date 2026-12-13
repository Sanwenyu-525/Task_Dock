/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { LifeScreen } from "../LifeScreen";

const state = vi.hoisted(() => ({
  scrollToEnd: vi.fn(),
  contentChanged: null as null | (() => void),
  showToast: vi.fn(),
  createPurchase: vi.fn(async () => { throw new Error("填写数量时必须填写单位"); }),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (props: Record<string, unknown>) => React.createElement(tag, {
    "aria-label": props.accessibilityLabel,
    "aria-live": props.accessibilityLiveRegion,
    role: props.accessibilityRole,
    disabled: props.disabled,
    onClick: props.onPress,
  }, props.children as React.ReactNode);
  return {
    View: host("div"), Text: host("span"), Pressable: host("button"),
    ScrollView: React.forwardRef((props: Record<string, unknown>, ref) => {
      React.useImperativeHandle(ref, () => ({ scrollToEnd: state.scrollToEnd }));
      if (typeof props.onContentSizeChange === "function") state.contentChanged = props.onContentSizeChange as () => void;
      return React.createElement("div", null, props.children as React.ReactNode);
    }),
    TextInput: (props: Record<string, unknown>) => React.createElement("input", {
      "aria-label": props.accessibilityLabel,
      value: props.value,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
        (props.onChangeText as (value: string) => void)(event.target.value),
    }),
    ActivityIndicator: () => null,
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Alert: { alert: vi.fn() },
  };
});
vi.mock("../../components/AppBar", async () => {
  const React = await import("react");
  return { AppBar: ({ right }: { right: React.ReactNode }) => React.createElement("div", null, right) };
});
vi.mock("../../components/HeaderIconButton", async () => {
  const React = await import("react");
  return { HeaderIconButton: (props: { accessibilityLabel: string; onPress: () => void }) =>
    React.createElement("button", { "aria-label": props.accessibilityLabel, onClick: props.onPress }) };
});
vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return { BottomSheet: (props: { visible: boolean; children: React.ReactNode }) =>
    props.visible ? React.createElement("div", { role: "dialog" }, props.children) : null };
});
vi.mock("../../components/ImageLightbox", () => ({ ImageLightbox: () => null }));
vi.mock("../../components/SearchField", () => ({ SearchField: () => null }));
vi.mock("../../components/TaskEditorSheet", () => ({ TaskEditorSheet: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: state.showToast }) }));
vi.mock("../../feedback/ToastLayoutProvider", () => ({ useToastPagePlacement: () => undefined }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0 }) }));
vi.mock("../../db/kv", () => ({ getSetting: async () => null }));
vi.mock("../../db/captureAssets", () => ({ listAssets: async () => [] }));
vi.mock("../../db/tasks", () => ({ listTasks: async () => [], createTask: vi.fn(), toggleTask: vi.fn() }));
vi.mock("../../lib/widgetSnapshot", () => ({ notifyWidgetDataChanged: vi.fn() }));
vi.mock("../../notifications/reminderEngine", () => ({ rescheduleAllReminders: vi.fn(), SNOOZE_SETTING_KEY: "snooze" }));
vi.mock("../../notifications/reminders", () => ({ scheduleReminder: vi.fn() }));
vi.mock("../../lib/life/receiptTransfer", () => ({ sendReceiptToDesktop: vi.fn() }));
vi.mock("../../db/life", () => ({
  createPurchase: state.createPurchase,
  loadDefaultCurrency: async () => "",
  lifeOverview: async () => ({ itemCount: 0, purchaseCount: 0, receiptCount: 0 }),
  listRecentPurchases: async () => [], listDocumentLinks: async () => [], listItems: async () => [], searchLife: async () => [],
  createDocumentLink: vi.fn(), createReceiptEvent: vi.fn(), deleteDocumentLink: vi.fn(),
  deletePurchase: vi.fn(), getEventDetail: vi.fn(), getItemHistory: vi.fn(), relinkDocument: vi.fn(), updatePurchase: vi.fn(),
}));

async function fill(container: HTMLElement, label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("生活购买表单错误反馈", () => {
  it("币种和单位校验失败显示在保存旁，内容布局后滚到错误且保留全部输入", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    state.scrollToEnd.mockClear();
    state.createPurchase.mockClear();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(React.createElement(LifeScreen, { nav: { back: vi.fn() } as never })));
      expect(container.textContent).toContain("分类 生活");
      expect(container.textContent).not.toContain("LIFE");
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="记录购买"]')!.click());
      const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
      await fill(dialog, "商品名称", "长表单验收商品");
      await fill(dialog, "数量", "2");
      await fill(dialog, "金额", "12");
      await fill(dialog, "备注", "一段保存失败后仍需保留的备注");
      const save = dialog.querySelector<HTMLButtonElement>('[aria-label="保存购买记录"]')!;
      await act(async () => save.click());
      let error = container.querySelector('[role="alert"]')!;
      expect(error).not.toBeNull();
      expect(error.textContent).toContain("必须选择货币");
      expect(save.nextElementSibling).toBe(error);
      expect(error.getAttribute("aria-live")).toBe("assertive");
      expect(state.createPurchase).not.toHaveBeenCalled();
      act(() => state.contentChanged!());
      expect(state.scrollToEnd).toHaveBeenCalledWith({ animated: false });
      await act(async () => Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "CNY")!.click());
      await act(async () => save.click());
      error = container.querySelector('[role="alert"]')!;
      expect(error.textContent).toContain("必须填写单位");
      expect(save.nextElementSibling).toBe(error);
      for (const [label, value] of [["商品名称", "长表单验收商品"], ["数量", "2"], ["金额", "12"], ["备注", "一段保存失败后仍需保留的备注"]]) {
        expect(dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value).toBe(value);
      }
      expect(save.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
