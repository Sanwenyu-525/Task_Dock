/**
 * @vitest-environment jsdom
 */
//! VolumeRow（卷行 · 折叠箭头，docs/ui-themes/26 §19 选型 D 箭头圆底座）：
//! 展开/折叠语义（data-open / aria-expanded / aria-controls）、
//! 选中态只在「含当前章 + 已折叠」时给出读屏补充说明，展开时不出现。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import VolumeRow from "./VolumeRow";

afterEach(cleanup);

describe("VolumeRow 卷行（D 箭头圆底座）", () => {
  it("默认展开：data-open=true、aria-expanded=true，箭头与圆点存在，无折叠提示", () => {
    const { container } = render(
      <VolumeRow title="第二卷 雾港迷局" meta="1 章 · 372 字" controlsId="vol-2" />,
    );
    const row = container.querySelector(".ui-volume-row") as HTMLElement;
    expect(row.getAttribute("data-open")).toBe("true");
    expect(row.getAttribute("data-active")).toBe("false");
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.getAttribute("aria-controls")).toBe("vol-2");
    expect(row.querySelector(".ui-volume-row-chevron")).not.toBeNull();
    expect(row.querySelector(".ui-volume-row-title")?.textContent).toBe("第二卷 雾港迷局");
    expect(row.querySelector(".ui-volume-row-meta")?.textContent).toBe("1 章 · 372 字");
    expect(row.querySelector(".ui-volume-row-hint")).toBeNull();
  });

  it("折叠：data-open=false、aria-expanded=false；折叠时箭头仍渲染（CSS 旋转 -90°）", () => {
    const { container } = render(<VolumeRow title="未分卷 / 分卷未知" meta="2 章 · 345 字" expanded={false} />);
    const row = container.querySelector(".ui-volume-row") as HTMLElement;
    expect(row.getAttribute("data-open")).toBe("false");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector(".ui-volume-row-chevron")).not.toBeNull();
  });

  it("含当前章（active）：展开时不出现弱提示；折叠时才出现圆点与读屏「含当前章」说明", () => {
    const { container, rerender } = render(
      <VolumeRow title="未分卷 / 分卷未知" meta="2 章 · 345 字" expanded active />,
    );
    const row = () => container.querySelector(".ui-volume-row") as HTMLElement;
    expect(row().getAttribute("data-active")).toBe("true");
    expect(row().getAttribute("data-open")).toBe("true");
    expect(row().querySelector(".ui-volume-row-hint")).toBeNull();
    expect(row().querySelector(".ui-volume-row-meta")?.textContent).toBe("2 章 · 345 字");

    rerender(<VolumeRow title="未分卷 / 分卷未知" meta="2 章 · 345 字" expanded={false} active />);
    expect(row().getAttribute("data-open")).toBe("false");
    expect(row().querySelector(".ui-volume-row-hint")?.textContent).toBe("（含当前章）");
    expect(row().querySelector(".ui-volume-row-meta")?.textContent).toBe("（含当前章）2 章 · 345 字");
  });

  it("meta 缺省时不渲染统计；className 透传", () => {
    const { container } = render(<VolumeRow title="第三卷" className="novel-ov-volume" />);
    const row = container.querySelector(".ui-volume-row") as HTMLElement;
    expect(row.classList.contains("novel-ov-volume")).toBe(true);
    expect(row.querySelector(".ui-volume-row-meta")).toBeNull();
  });

  it("点击触发 onToggle；disabled 时不触发", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<VolumeRow title="第二卷 雾港迷局" meta="1 章 · 372 字" onToggle={onToggle} />);
    const row = screen.getByRole("button", { name: /第二卷 雾港迷局/ });
    expect(row.getAttribute("type")).toBe("button");
    fireEvent.click(row);
    expect(onToggle).toHaveBeenCalledTimes(1);

    onToggle.mockClear();
    rerender(<VolumeRow title="第二卷 雾港迷局" meta="1 章 · 372 字" disabled onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: /第二卷 雾港迷局/ }));
    expect(onToggle).not.toHaveBeenCalled();
  });
});