/** @vitest-environment jsdom */
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import CatalogWorkbench from "./CatalogWorkbench";
import FocusWorkbench from "./FocusWorkbench";
import { builtinToCatalog, hookToCatalog, type CatalogAsset } from "./catalogModel";
import { PREVIEW_COMPONENT_ID } from "./preview/componentIds";
import PreviewWorkbench from "./preview/PreviewWorkbench";
import { previewEntryForAsset } from "./preview/registry";
import { usePreviewSession } from "./preview/usePreviewSession";

const checkbox = builtinToCatalog(BUILTIN_MANIFEST.assets.find(item => item.id === PREVIEW_COMPONENT_ID.Checkbox)!);

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mountFocus() {
  return render(<FocusWorkbench asset={checkbox} assets={[checkbox]} selectedKey={checkbox.key}
    onSelect={vi.fn()} onBack={vi.fn()} onCopy={vi.fn()} />);
}

describe("组件详情操作连续性", () => {
  it("重试加载时焦点留在窄窗抽屉，加载完成后转到关闭按钮", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 960 });
    const user = userEvent.setup();
    const asset = hookToCatalog({ id: "hook:retry", name: "useRetry", modulePath: "src/hooks/useRetry.ts" });
    let resolveRetry!: (item: CatalogAsset) => void;
    const retry = new Promise<CatalogAsset>(resolve => { resolveRetry = resolve; });
    const loadDetail = vi.fn<(item: CatalogAsset) => Promise<CatalogAsset>>()
      .mockRejectedValueOnce(new Error("unavailable")).mockReturnValueOnce(retry);
    render(<CatalogWorkbench assets={[asset]} loadDetail={loadDetail} defaultView="list" onNotice={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: asset.name });
    await user.click(trigger);
    const panel = screen.getByRole("dialog", { name: t("cl.view.inspectorToggle") });
    const back = within(panel).getByRole("button", { name: t("cl.view.back") });
    expect(await within(panel).findByText(t("cl.detail.loadFailed"))).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: t("cl.detail.retry") }));
    expect(document.activeElement).toBe(back);
    await act(async () => resolveRetry(asset));
    const close = within(panel).getByRole("button", { name: t("cl.view.inspectorClose") });
    expect(document.activeElement).toBe(close);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: t("cl.view.inspectorToggle") })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("详情与完整预览保留同一份事件，完整预览清空后详情同步清空", async () => {
    const user = userEvent.setup();
    mountFocus();
    const canvas = document.querySelector<HTMLElement>(".cl-focus-canvas")!;
    await user.click(await within(canvas).findByRole("checkbox", { name: "启用通知" }));
    const open = screen.getByRole("button", { name: t("cl.preview.full") });
    await user.click(open);
    const full = screen.getByRole("dialog", { name: t("cl.full.aria", { name: checkbox.name }) });
    const feedback = full.querySelector<HTMLElement>(".cl-preview-feedback")!;
    expect(feedback.textContent).toContain("onChange → false");
    await user.click(within(full).getByRole("checkbox", { name: "启用通知" }));
    expect(feedback.textContent).toContain("onChange → true");
    await user.click(within(full).getByRole("button", { name: t("cl.full.close") }));
    expect(document.activeElement).toBe(open);
    await user.click(screen.getByRole("tab", { name: t("cl.inspector.tab.events") }));
    const events = screen.getByRole("tabpanel", { name: t("cl.inspector.tab.events") });
    expect(events.textContent).toContain("onChange → true");
    expect(events.textContent).toContain("onChange → false");
    await user.click(open);
    const reopened = screen.getByRole("dialog", { name: t("cl.full.aria", { name: checkbox.name }) });
    await user.click(within(reopened.querySelector<HTMLElement>(".cl-preview-feedback")!).getByRole("button", { name: "清空" }));
    await user.click(within(reopened).getByRole("button", { name: t("cl.full.close") }));
    expect(within(events).getByRole("button", { name: "清空" })).toHaveProperty("disabled", true);
    expect(events.textContent).not.toContain("onChange →");
  });

  it("完整预览的主题菜单先响应 Escape，再关闭预览并归还焦点", async () => {
    const user = userEvent.setup();
    mountFocus();
    const open = screen.getByRole("button", { name: t("cl.preview.full") });
    await user.click(open);
    const full = screen.getByRole("dialog", { name: t("cl.full.aria", { name: checkbox.name }) });
    const close = within(full).getByRole("button", { name: t("cl.full.close") });
    await waitFor(() => expect(document.activeElement).toBe(close));
    const theme = within(full).getByRole("combobox", { name: t("cl.full.theme") });
    expect(theme.tagName).toBe("BUTTON");
    await user.click(theme);
    expect(await screen.findByRole("listbox", { name: t("cl.full.theme") })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: t("cl.full.theme") })).toBeNull();
    expect(full.isConnected).toBe(true);
    expect(document.activeElement).toBe(theme);
    await user.keyboard("{Escape}");
    expect(full.isConnected).toBe(false);
    expect(document.activeElement).toBe(open);
  });

  it("宿主预览在完整预览往返后也保留事件与受控值", async () => {
    const user = userEvent.setup();
    render(<PreviewWorkbench component={checkbox.builtin!} entry={previewEntryForAsset(checkbox.id, checkbox.modulePath)!} />);
    const stage = document.querySelector<HTMLElement>(".cl-preview-stage")!;
    await user.click(await within(stage).findByRole("checkbox", { name: "启用通知" }));
    await user.click(screen.getByRole("button", { name: t("cl.preview.full") }));
    const full = screen.getByRole("dialog", { name: t("cl.full.aria", { name: checkbox.name }) });
    expect(full.querySelector(".cl-preview-feedback")?.textContent).toContain("onChange → false");
    await user.click(within(full).getByRole("checkbox", { name: "启用通知" }));
    await user.click(within(full).getByRole("button", { name: t("cl.full.close") }));
    expect(document.querySelector(".cl-preview-feedback")?.textContent).toContain("onChange → true");
    expect(screen.getByRole("checkbox", { name: "启用通知" })).toHaveProperty("checked", true);
  });

  it("场景列表支持上下键与 Home/End，自动激活且只保留一个 Tab 入口", async () => {
    const user = userEvent.setup();
    mountFocus();
    await user.click(screen.getByRole("button", { name: t("cl.preview.full") }));
    const full = screen.getByRole("dialog", { name: t("cl.full.aria", { name: checkbox.name }) });
    const scenarios = within(full).getByRole("listbox", { name: t("cl.full.scenarios") });
    const options = within(scenarios).getAllByRole("option");
    options[0].focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(options[1]);
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(options.filter(option => option.tabIndex === 0)).toHaveLength(1);
    expect(within(full).getByRole("checkbox", { name: "启用通知" })).toHaveProperty("checked", false);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(options[0]);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(options.at(-1));
    expect(options.at(-1)?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(options[0]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(options.at(-1));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(options[0]);
    expect(options.filter(option => option.tabIndex === 0)).toEqual([options[0]]);
  });

  it("连续操作超过事件保留上限后，各条记录仍有唯一标识", () => {
    const { result } = renderHook(() => usePreviewSession(checkbox.builtin!, previewEntryForAsset(checkbox.id, checkbox.modulePath)!));
    act(() => {
      for (let index = 0; index < 16; index++) result.current.logEvent("event " + index);
    });
    expect(result.current.events).toHaveLength(12);
    expect(new Set(result.current.events.map(event => event.id)).size).toBe(12);
    expect(result.current.events[0].text).toBe("event 15");
  });
});
