/**
 * @vitest-environment jsdom
 *
 * V3.1.1 P1：所有资产类型都保留详情工作台，不因“无 PreviewRegistry”整页丢失。
 * React 组件继续走 PreviewSession；样式走真实 DOM；外部走 Storybook；元数据保留检查器。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import type { ScannedComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import {
  builtinToCatalog,
  hookToCatalog,
  scannedToCatalog,
  styleToCatalog,
  type CatalogAsset,
} from "./catalogModel";
import FocusWorkbench from "./FocusWorkbench";
import { previewEntryForAsset } from "./preview/registry";

const allCatalog = BUILTIN_MANIFEST.assets.map(builtinToCatalog);
const reactAsset = allCatalog.find(
  (asset) => asset.builtin && previewEntryForAsset(asset.id, asset.modulePath),
);
const metadataAsset =
  allCatalog.find(
    (asset) => asset.builtin && !asset.props.length && asset.previewReason && !asset.builtin.hostComponentId && !previewEntryForAsset(asset.id, asset.modulePath),
  ) ?? hookToCatalog({ id: "hook:demo", name: "useDemo", modulePath: "src/hooks/useDemo.ts" });

const externalScan: ScannedComponentMeta = {
  id: "scan:external-button",
  sourceId: "src-external",
  name: "ExternalButton",
  exportName: "ExternalButton",
  exportKind: "named",
  relativeFilePath: "src/components/ExternalButton.tsx",
  lineStart: 12,
  category: "basic",
  categoryOrigin: "detected",
  description: "外部项目的按钮；只在 Storybook 隔离窗口连接查看。",
  props: [
    {
      name: "label",
      type: "string",
      required: true,
      defaultValue: null,
      description: "按钮文案",
      values: null,
      control: "text",
    },
  ],
  propsTypeName: "ExternalButtonProps",
  parseStatus: "complete",
  contentHash: "hash-external",
  previewMode: "storybook",
};
const externalAsset = scannedToCatalog(externalScan);

function noop() {}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
});

afterEach(() => cleanup());

function renderFocus(asset: CatalogAsset | undefined) {
  if (!asset) throw new Error("React 资产缺失");
  render(
    <FocusWorkbench
      asset={asset}
      assets={allCatalog}
      selectedKey={asset.key}
      onSelect={noop}
      onBack={noop}
      onCopy={noop}
    />,
  );
}

describe("FocusWorkbench 资产类型覆盖", () => {
  it.each(BUILTIN_MANIFEST.styleAssets.filter(style => style.previewCapability !== "metadata-only"))("样式资产 $name 进入专注模式并展示真实变体/尺寸", (style) => {
    const asset = styleToCatalog(style);
    render(
      <FocusWorkbench
        asset={asset}
        assets={allCatalog.concat(asset)}
        selectedKey={asset.key}
        onSelect={noop}
        onBack={noop}
        onCopy={noop}
      />,
    );
    expect(document.querySelector(".cl-style-detail")).not.toBeNull();
    // 变体/尺寸是全局 Select 触发器（combobox），不是原生 select。
    expect(document.querySelectorAll(".cl-style-controls .ui-select-trigger").length).toBe(2);
    expect(document.querySelectorAll(".cl-style-gallery-item").length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: "样式规则" })).toBeTruthy();
  });

  it("模块样式展示真实声明与源码位置", () => {
    const rule = BUILTIN_MANIFEST.styleAssets.find(style => style.selector === ".fw-toolbar" && style.previewCapability === "metadata-only");
    expect(rule).toBeDefined();
    renderFocus(styleToCatalog(rule!));
    const source = document.querySelector("[data-style-source]");
    expect(source?.getAttribute("data-style-source")).toBe(rule!.source);
    expect(source?.textContent).toContain(rule!.declarations);
  });

  it("外部 Storybook 资产保留隔离连接面板与元数据检查器", () => {
    render(
      <FocusWorkbench
        asset={externalAsset}
        assets={allCatalog.concat(externalAsset)}
        selectedKey={externalAsset.key}
        onSelect={noop}
        onBack={noop}
        onCopy={noop}
      />,
    );
    expect(screen.getByText("Storybook 预览")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "属性" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "源码" }));
    expect(screen.getAllByText("src/components/ExternalButton.tsx").length).toBeGreaterThan(0);
    expect(screen.getByText(/解析状态：complete/)).toBeTruthy();
    expect(screen.getByText(/仅读取本机 index\.json/)).toBeTruthy();
  });

  it("无预览元数据资产仍保留 Props、类型、默认值、源码、依赖与使用位置", () => {
    render(
      <FocusWorkbench
        asset={metadataAsset}
        assets={allCatalog.concat(metadataAsset)}
        selectedKey={metadataAsset.key}
        onSelect={noop}
        onBack={noop}
        onCopy={noop}
      />,
    );
    expect(document.querySelector(".cl-focus-workbench")).not.toBeNull();
    expect(document.querySelector(".cl-focus-inspector")).not.toBeNull();
    expect(screen.getByText(/未解析到 Props/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "源码" }));
    expect(screen.getByText("预览条件")).toBeTruthy();
    expect(screen.getAllByText(metadataAsset.previewReason ?? "该资产没有可运行的静态预览，但元数据仍完整保留。").length)
      .toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: "依赖" }));
    expect(screen.getAllByText(/扫描未登记依赖模块|依赖/).length).toBeGreaterThan(0);
  });

  it("Hook 不强制视觉预览，但仍可查看源码和解析状态", () => {
    const hook = hookToCatalog({
      id: "hook:useThing",
      name: "useThing",
      modulePath: "src/hooks/useThing.ts",
      description: "测试 Hook",
    });
    render(
      <FocusWorkbench
        asset={hook}
        assets={allCatalog.concat(hook)}
        selectedKey={hook.key}
        onSelect={noop}
        onBack={noop}
        onCopy={noop}
      />,
    );
    expect(document.querySelector(".cl-preview--empty")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "调用签名" })).toBeTruthy();
    expect(screen.getAllByText(/Hook 不创建视觉预览/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: "源码" }));
    expect(screen.getAllByText("src/hooks/useThing.ts").length).toBeGreaterThan(0);
    expect(screen.getByText(/解析状态：partial/)).toBeTruthy();
  });

  it("React 组件仍使用 PreviewSession/Props Playground", () => {
    renderFocus(reactAsset);
    expect(document.querySelector(".cl-preview-stage")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "属性" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "状态" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /完整预览/ })).toBeTruthy();
  });

  it.each([
    ["真实组件", reactAsset],
    ["元数据", metadataAsset],
  ] as const)("%s 检查器支持方向键自动激活，Tab 进入关联内容区", async (_, asset) => {
    const user = userEvent.setup();
    renderFocus(asset);
    const inspector = document.querySelector(".cl-focus-inspector") as HTMLElement;
    const tablist = within(inspector).getByRole("tablist");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs[0].textContent).toBe(asset?.style ? "样式规则" : asset?.assetType === "hook" ? "调用签名" : "属性");
    tabs[0].focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].tabIndex).toBe(-1);
    expect(tabs[1].tabIndex).toBe(0);
    const panel = within(inspector).getByRole("tabpanel", { name: tabs[1].textContent! });
    expect(tabs[1].getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1].id);
    await user.tab();
    expect(document.activeElement).toBe(panel);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(tabs[1]);
  });

  it("专注画布使用独立滚动区，Dialog Portal 不被包入滚动区", async () => {
    renderFocus(allCatalog.find((asset) => asset.builtin?.exportName === "Dialog"));
    const host = document.querySelector<HTMLElement>(".cl-preview-host--fill");
    const scroll = host?.querySelector(":scope > .cl-preview-scroll");
    expect(scroll?.querySelector(".cl-preview-content")).not.toBeNull();
    expect(host?.querySelector(":scope > .cl-preview-portal-host")).not.toBeNull();
    expect(scroll?.querySelector(".cl-preview-portal-host")).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "预览尺寸" }));
    fireEvent.click(await screen.findByRole("option", { name: "容器 360" }));
    expect(host?.dataset.previewSize).toBe("narrow");
    expect(host?.style.maxWidth).toBe("");

    fireEvent.click(await screen.findByRole("button", { name: "打开对话框" }));
    const dialog = await screen.findByRole("dialog", { name: "示例对话框" });
    expect(dialog.closest(".cl-preview-portal-host")?.parentElement).toBe(host);
    expect(dialog.closest(".cl-preview-scroll")).toBeNull();
  });

  it("专注画布的独立视口保留真实 iframe 和选中尺寸", async () => {
    renderFocus(reactAsset);
    fireEvent.click(screen.getByRole("combobox", { name: "预览尺寸" }));
    fireEvent.click(await screen.findByRole("option", { name: "独立视口 360×640" }));
    const frame = screen.getByTitle("独立视口预览") as HTMLIFrameElement;
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.width).toBe("360");
    expect(frame.height).toBe("640");
    expect(frame.parentElement?.className).toBe("cl-preview-viewport-scroll");
    await waitFor(() => {
      expect(frame.contentDocument?.querySelector('[data-preview-fit="viewport"] .cl-preview-content'))
        .toBeTruthy();
    });
  });

  it("窗口从 1440 缩到 1024/760 时不再保留两个展开面板", async () => {
    renderFocus(reactAsset);
    expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull();
    expect(document.querySelector(".cl-focus-inspector")).not.toBeNull();

    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(document.querySelector(".cl-focus-tree-panel")).not.toBeNull();
      expect(document.querySelector(".cl-focus-inspector")).toBeNull();
    });

    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 760 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(document.querySelector(".cl-focus-tree-panel")).toBeNull();
      expect(document.querySelector(".cl-focus-inspector")).toBeNull();
      expect(document.querySelector(".cl-focus-canvas")).not.toBeNull();
    });
  });
});
