/**
 * @vitest-environment jsdom
 */
//! CollapsibleSection 外观：default 经典卡片、divided 分隔线极简、island 浮岛分段
//! （docs/ui-themes/26 §17 选型）；三案共享同一套展开/收起、aria 关联与焦点回收行为。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CollapsibleSection, { type CollapsibleSectionAppearance } from "./CollapsibleSection";

afterEach(cleanup);

describe("CollapsibleSection 外观", () => {
  it("默认（经典卡片）不附加外观类，data-appearance=default", () => {
    const { container } = render(
      <CollapsibleSection title="默认分组" defaultExpanded>
        <div>内容</div>
      </CollapsibleSection>,
    );
    const section = container.querySelector("[data-collapsible-section]") as HTMLElement;
    expect(section.className).toBe("collapsible-section");
    expect(section.getAttribute("data-appearance")).toBe("default");
  });

  it("divided / island 附加对应外观类", () => {
    const { container, rerender } = render(
      <CollapsibleSection title="分隔线分组" appearance="divided">
        内容
      </CollapsibleSection>,
    );
    const section = () => container.querySelector("[data-collapsible-section]") as HTMLElement;
    expect(section().classList.contains("collapsible-section--divided")).toBe(true);
    expect(section().classList.contains("collapsible-section--island")).toBe(false);
    expect(section().getAttribute("data-appearance")).toBe("divided");

    rerender(
      <CollapsibleSection title="浮岛分组" appearance="island">
        内容
      </CollapsibleSection>,
    );
    expect(section().classList.contains("collapsible-section--island")).toBe(true);
    expect(section().classList.contains("collapsible-section--divided")).toBe(false);
    expect(section().getAttribute("data-appearance")).toBe("island");
  });

  it.each<CollapsibleSectionAppearance>(["default", "divided", "island"])(
    "外观 %s 保持展开/收起、内容卸载与 aria 关联一致",
    (appearance) => {
      const onExpandedChange = vi.fn();
      render(
        <CollapsibleSection
          title="解析说明"
          description="只读扫描，不执行项目代码"
          badge="3"
          defaultExpanded
          appearance={appearance}
          onExpandedChange={onExpandedChange}
        >
          <button type="button">查看</button>
        </CollapsibleSection>,
      );

      const toggle = screen.getByRole("button", { name: /解析说明/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const body = document.getElementById(toggle.getAttribute("aria-controls") as string);
      expect(body).not.toBeNull();
      expect(body?.hidden).toBe(false);
      expect(screen.getByRole("button", { name: "查看" })).toBeTruthy();
      expect(screen.getByText("3")).toBeTruthy();

      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(body?.hidden).toBe(true);
      expect(screen.queryByRole("button", { name: "查看" })).toBeNull();
      expect(onExpandedChange).toHaveBeenLastCalledWith(false);
    },
  );

  it("island 带图标时保留 has-icon，且右侧操作区不误触折叠", () => {
    const onExpandedChange = vi.fn();
    const { container } = render(
      <CollapsibleSection
        title="浮岛分组"
        icon={<span data-testid="icon">◇</span>}
        actions={<button type="button">重置</button>}
        appearance="island"
        onExpandedChange={onExpandedChange}
      >
        内容
      </CollapsibleSection>,
    );
    const section = container.querySelector("[data-collapsible-section]") as HTMLElement;
    expect(section.classList.contains("has-icon")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    expect(onExpandedChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /浮岛分组/ }).getAttribute("aria-expanded")).toBe("false");
  });
});