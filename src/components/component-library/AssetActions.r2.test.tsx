/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CatalogAsset } from "./catalogModel";

const mocks = vi.hoisted(() => ({ assetPrompt: vi.fn(), copyText: vi.fn() }));
vi.mock("./assetPrompt", () => ({ assetPrompt: mocks.assetPrompt }));
vi.mock("../../lib/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("../../i18n", () => ({ t: (key: string) => key }));

import { AssetActions, InspectorViews, useInspectorPrompt } from "./AssetActions";

beforeEach(() => {
  mocks.copyText.mockReset().mockResolvedValue(true);
  mocks.assetPrompt.mockReset().mockImplementation((_asset, mode, root, _session, options) =>
    [mode, options.quality, root.dataset.previewSize].join("/"));
});
afterEach(cleanup);

const asset = { key: "fixture", name: "Fixture", assetType: "react-component" } as CatalogAsset;

function Fixture() {
  const prompt = useInspectorPrompt(asset.key);
  return (
    <InspectorViews prompt={prompt} onClose={vi.fn()}>
      <div className="cl-focus-workbench" data-preview-size="960"><AssetActions asset={asset} /></div>
    </InspectorViews>
  );
}

function open() {
  const view = render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "cl.ai.label" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  return { ...view, dialog: screen.getByRole("region", { name: "cl.ai.title" }) };
}

describe("AssetActions R2 prompt preview", () => {
  it("两个使用方式独立于三档详略，默认标准，复制的是当前全文", async () => {
    const { dialog } = open();
    const mode = within(dialog).getByRole("radiogroup", { name: "cl.ai.purpose" });
    const quality = within(dialog).getByRole("radiogroup", { name: "cl.ai.quality" });
    const text = () => within(dialog).getByLabelText("cl.ai.body").textContent;
    expect(within(mode).getAllByRole("radio")).toHaveLength(2);
    expect(within(quality).getAllByRole("radio")).toHaveLength(3);
    const standard = within(quality).getByRole("radio", { name: "cl.ai.quality.standard" });
    expect(standard.getAttribute("aria-checked")).toBe("true");
    expect(text()).toBe("portable/2/960");

    standard.focus();
    fireEvent.keyDown(standard, { key: "Home" });
    expect(document.activeElement).toBe(within(quality).getByRole("radio", { name: "cl.ai.quality.brief" }));
    expect(text()).toBe("portable/1/960");
    fireEvent.click(within(mode).getByRole("radio", { name: "cl.ai.reuse" }));
    expect(text()).toBe("reuse/1/960");
    fireEvent.click(within(quality).getByRole("radio", { name: "cl.ai.quality.detailed" }));
    expect(text()).toBe("reuse/3/960");
    const displayed = text();
    fireEvent.click(within(dialog).getByRole("button", { name: "cl.ai.copyFull" }));
    await waitFor(() => expect(mocks.copyText).toHaveBeenCalledExactlyOnceWith(displayed));
  });

  it("工具栏在第一次复制完成前允许切换和重新打开，但不会写入第二份剪贴板", async () => {
    let finishFirst!: (ok: boolean) => void;
    mocks.copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finishFirst = resolve; }));
    const { dialog } = open();
    const copyButton = (root: HTMLElement) =>
      within(root).getByRole("button", { name: "cl.ai.copyFull" }) as HTMLButtonElement;
    fireEvent.click(copyButton(dialog));
    expect(mocks.copyText).toHaveBeenCalledExactlyOnceWith("portable/2/960");

    fireEvent.click(within(dialog).getByRole("radio", { name: "cl.ai.reuse" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "cl.ai.quality.detailed" }));
    expect(within(dialog).getByLabelText("cl.ai.body").textContent).toBe("reuse/3/960");
    expect(copyButton(dialog).disabled).toBe(true);
    fireEvent.click(copyButton(dialog));
    expect(mocks.copyText).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "cl.ai.back" }));
    fireEvent.click(screen.getByRole("button", { name: "cl.ai.label" }));
    const reopened = screen.getByRole("region", { name: "cl.ai.title" });
    fireEvent.click(within(reopened).getByRole("radio", { name: "cl.ai.quality.brief" }));
    expect(copyButton(reopened).disabled).toBe(true);
    await act(async () => { finishFirst(true); });
    expect(copyButton(reopened).disabled).toBe(false);
    expect(within(reopened).queryByText("cl.ai.copied")).toBeNull();

    fireEvent.click(copyButton(reopened));
    await waitFor(() => expect(mocks.copyText).toHaveBeenNthCalledWith(2, "portable/1/960"));
    await within(reopened).findByText("cl.ai.copied");
  });

  it("切换时沿用打开前的预览量测，背景随后被修改也不会污染已生成文本", () => {
    const { dialog, container } = open();
    const preview = container.querySelector<HTMLElement>(".cl-focus-workbench")!;
    preview.dataset.previewSize = "400";
    fireEvent.click(within(dialog).getByRole("radio", { name: "cl.ai.quality.detailed" }));
    expect(within(dialog).getByLabelText("cl.ai.body").textContent).toBe("portable/3/960");
    expect(mocks.assetPrompt).toHaveBeenCalledTimes(6);
  });

  it("连续触发不重复采样；切换等级从正文顶部阅读，质量提示与底栏复制同步", async () => {
    const { dialog, container } = open();
    fireEvent.click(container.querySelector(".cl-ai-action button")!);
    expect(mocks.assetPrompt).toHaveBeenCalledTimes(6);
    expect(screen.getAllByRole("region", { name: "cl.ai.title" })).toHaveLength(1);
    const original = within(dialog).getByLabelText("cl.ai.body");
    original.scrollTop = 380;
    expect(within(dialog).getByText("cl.ai.quality.standardHint")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: "cl.ai.quality.detailed" }));
    const next = within(dialog).getByLabelText("cl.ai.body");
    expect(next.scrollTop).toBe(0);
    expect(next.textContent).toBe("portable/3/960");
    expect(within(dialog).getByText("cl.ai.quality.detailedHint")).toBeTruthy();
    const button = within(dialog).getByRole("button", { name: "cl.ai.copyFull" });
    expect(button.closest("footer")).toBe(next.nextElementSibling);
    mocks.copyText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(button);
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "cl.detail.copyFailed");
    fireEvent.click(button);
    await within(dialog).findByText("cl.ai.copied");
    expect(mocks.copyText.mock.calls).toEqual([[next.textContent], [next.textContent]]);
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});
