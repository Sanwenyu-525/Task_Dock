/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { t } from "../../i18n";
import { STYLE_LIBRARY } from "../../lib/componentLibrary/styleLibrary";
import StyleLibraryPanel from "./StyleLibraryPanel";

function styleCards(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLButtonElement>(".cl-style-card")];
}

afterEach(cleanup);

describe("StyleLibraryPanel 风格库视图", () => {
  it("渲染四套风格卡片，默认选中第一套并展示同一份示例", () => {
    const { container } = render(<StyleLibraryPanel />);
    const buttons = styleCards(container);
    expect(buttons).toHaveLength(STYLE_LIBRARY.length);

    buttons.forEach((button, index) => {
      expect(button.getAttribute("aria-pressed")).toBe(String(index === 0));
    });

    const preview = container.querySelector(".cl-style-preview");
    expect(preview?.getAttribute("data-style")).toBe(STYLE_LIBRARY[0].id);
    expect(preview?.querySelector(".cl-sample")).toBeTruthy();
    expect(container.textContent).toContain(t("cl.styleLibrary.sampleTitle"));
  });

  it("点击切换风格后，预览 data-style 与选中态同步更新", () => {
    const { container } = render(<StyleLibraryPanel />);
    const buttons = styleCards(container);
    const target = STYLE_LIBRARY[2];

    fireEvent.click(buttons[2]);

    const preview = container.querySelector(".cl-style-preview");
    expect(preview?.getAttribute("data-style")).toBe(target.id);
    expect(buttons[2].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("卡片为原生 button、键盘可聚焦；Token 依据随当前风格更新", () => {
    const { container } = render(<StyleLibraryPanel />);
    const buttons = styleCards(container);

    buttons[1].focus();
    expect(document.activeElement).toBe(buttons[1]);

    fireEvent.click(buttons[1]);
    const active = STYLE_LIBRARY[1];
    const tokenChips = container.querySelectorAll(".cl-style-token");
    expect(tokenChips).toHaveLength(active.tokens.length);
    expect(container.textContent).toContain(active.tokens[0]);
  });

  it("预览样式作用域隔离：data-style 只出现在预览容器内", () => {
    const { container } = render(<StyleLibraryPanel />);
    const scoped = container.querySelectorAll("[data-style]");
    expect(scoped).toHaveLength(1);
    expect(scoped[0].classList.contains("cl-style-preview")).toBe(true);
  });

  it("纸墨索引展示六个色板槽位，其余风格不渲染色板", () => {
    const { container } = render(<StyleLibraryPanel />);
    const buttons = styleCards(container);
    const paperIndex = STYLE_LIBRARY.find((family) => family.id === "paper-index");
    expect(paperIndex?.palette).toHaveLength(6);

    expect(container.querySelectorAll(".cl-style-swatch")).toHaveLength(0);

    const targetIndex = STYLE_LIBRARY.findIndex((family) => family.id === "paper-index");
    fireEvent.click(buttons[targetIndex]);
    const swatches = [...container.querySelectorAll<HTMLElement>(".cl-style-swatch")];
    expect(swatches.map((node) => node.dataset.swatch)).toEqual(
      paperIndex?.palette?.map((swatch) => swatch.slot),
    );
    expect(swatches[0].getAttribute("title")).toBe(paperIndex?.palette?.[0].token);

    fireEvent.click(buttons[0]);
    expect(container.querySelectorAll(".cl-style-swatch")).toHaveLength(0);
  });
});
