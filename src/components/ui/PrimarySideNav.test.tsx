/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PrimarySideNav, { type PrimarySideNavItem } from "./PrimarySideNav";

const items: readonly PrimarySideNavItem[] = [
  { id: "tasks", label: "任务", count: 12, group: "工作区" },
  { id: "files", label: "文件", count: 4, group: "工作区" },
  { id: "clip", label: "剪贴板", count: 28, group: "工作区" },
  { id: "apps", label: "应用", count: 9, group: "工作区" },
  { id: "library", label: "组件库", group: "系统" },
  { id: "settings", label: "设置", group: "系统", pinned: true },
];

afterEach(cleanup);

describe("PrimarySideNav", () => {
  it("rail：图标按钮带 aria-label 与当前页标记，方向键移动焦点，点击触发 onChange", () => {
    const onChange = vi.fn();
    render(<PrimarySideNav aria-label="主导航" appearance="rail" items={items} value="tasks" onChange={onChange} />);
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>("[data-psn-item]"));
    expect(buttons).toHaveLength(6);
    expect(screen.getByRole("button", { name: "任务" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "文件" }).hasAttribute("aria-current")).toBe(false);

    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: "End" });
    expect(document.activeElement).toBe(buttons[5]);

    fireEvent.click(buttons[1]);
    expect(onChange).toHaveBeenCalledWith("files");
  });

  it("sidebar：分类可折叠并保留 aria-controls，选中项带 aria-current 与计数徽标", () => {
    const onChange = vi.fn();
    render(
      <PrimarySideNav
        aria-label="主导航"
        appearance="sidebar"
        items={items}
        value="tasks"
        workspace={{ name: "任务面板", subtitle: "本地工作区" }}
        onChange={onChange}
      />,
    );
    const workspaceCat = screen.getByRole("button", { name: "工作区" });
    expect(workspaceCat.getAttribute("aria-expanded")).toBe("true");
    const groupId = workspaceCat.getAttribute("aria-controls") ?? "";
    expect(document.getElementById(groupId)?.hidden).toBe(false);

    fireEvent.click(workspaceCat);
    expect(workspaceCat.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(groupId)?.hidden).toBe(true);
    expect(screen.queryByRole("button", { name: /^任务/ })).toBeNull();

    fireEvent.click(workspaceCat);
    const tasks = screen.getByRole("button", { name: /^任务/ });
    expect(tasks.getAttribute("aria-current")).toBe("page");
    expect(tasks.textContent).toContain("12");
    fireEvent.click(screen.getByRole("button", { name: /^应用/ }));
    expect(onChange).toHaveBeenCalledWith("apps");
  });

  it("island：带计数徽标与选中药丸滑块", () => {
    const onChange = vi.fn();
    render(<PrimarySideNav aria-label="主导航" appearance="island" items={items} value="tasks" onChange={onChange} />);
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const selected = nav.querySelector<HTMLButtonElement>('[data-psn-item="tasks"]');
    expect(selected?.classList.contains("is-active")).toBe(true);
    expect(selected?.querySelector(".primary-side-nav-badge")?.textContent).toBe("12");
    expect(nav.querySelector(".primary-side-nav-thumb")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "剪贴板" }));
    expect(onChange).toHaveBeenCalledWith("clip");
  });

  it("sortable：Alt+方向键重排并播报，拖拽到另一项上方时给出新顺序", () => {
    const onReorder = vi.fn();
    render(
      <PrimarySideNav aria-label="主导航" appearance="sortable" items={items} value="tasks" onChange={() => {}} onReorder={onReorder} />,
    );
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const first = nav.querySelector<HTMLButtonElement>('[data-psn-item="tasks"]');
    expect(first).not.toBeNull();
    first?.focus();
    fireEvent.keyDown(first!, { key: "ArrowDown", altKey: true });
    expect(onReorder).toHaveBeenLastCalledWith(["files", "tasks", "clip", "apps", "library", "settings"]);
    expect(screen.getByRole("status").textContent).toContain("已移动到第 2 位");

    const tasksAfter = nav.querySelector<HTMLButtonElement>('[data-psn-item="tasks"]');
    const apps = nav.querySelector<HTMLButtonElement>('[data-psn-item="apps"]');
    fireEvent.dragStart(tasksAfter!);
    expect(tasksAfter?.classList.contains("is-dragging")).toBe(true);
    fireEvent.dragOver(apps!, { clientY: 0 });
    expect(apps?.classList.contains("is-drop-before")).toBe(true);
    fireEvent.drop(apps!, { clientY: 0 });
    expect(onReorder).toHaveBeenLastCalledWith(["files", "clip", "tasks", "apps", "library", "settings"]);
  });
});