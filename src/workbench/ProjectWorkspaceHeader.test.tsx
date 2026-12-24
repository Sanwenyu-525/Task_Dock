/**
 * @vitest-environment jsdom
 */
//! 小说项目页头的根目录三态与窄屏操作收敛。
//!
//! 契约：无根目录只给「设置根目录」；目录存在给「打开根目录 + 项目设置」；
//! 已登记但目录失效只给「重新设置根目录」并在副标题说明；窄窗口把次级
//! 「项目设置」收进现有 DropdownMenu，不重复渲染同一动作。

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import type { WorkspaceProject } from "../lib/bridge";
import ProjectWorkspaceHeader from "./ProjectWorkspaceHeader";

const project = (patch: Partial<WorkspaceProject>): WorkspaceProject => ({
  id: "p1",
  name: "正文精修验收",
  kind: "novel",
  status: "active",
  rootPath: "",
  rootExists: false,
  devProjectId: null,
  devProjectExists: false,
  devProjectName: null,
  note: "",
  itemCount: 0,
  taskLinkCount: 0,
  createdAt: "2026-12-03T00:00:00+00:00",
  updatedAt: "2026-12-03T00:00:00+00:00",
  ...patch,
});

function renderHeader(overrides: {
  rootPath?: string;
  rootExists?: boolean;
  onOpenSettings?: () => void;
  onOpenRootFolder?: () => void;
}) {
  return render(
    <ProjectWorkspaceHeader
      project={project({
        rootPath: overrides.rootPath ?? "",
        rootExists: overrides.rootExists ?? false,
      })}
      profile={WORKSPACE_PROFILES.novel}
      itemsCount={0}
      linksCount={0}
      archived={false}
      loadError={null}
      onReload={() => {}}
      onNavigateWorkbench={() => {}}
      onOpenSettings={overrides.onOpenSettings}
      onOpenRootFolder={overrides.onOpenRootFolder}
    />,
  );
}

const originalWidth = window.innerWidth;

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

describe("ProjectWorkspaceHeader · 根目录三态", () => {
  it("研发页头可更换工作目录，归档后只展示原路径", () => {
    const onEditRootFolder = vi.fn();
    const active = project({ kind: "development", rootPath: "D:\\Develop\\Alpha", rootExists: true });
    const renderFor = (archived: boolean) => <ProjectWorkspaceHeader
      project={active} profile={WORKSPACE_PROFILES.development}
      itemsCount={0} linksCount={0} archived={archived} loadError={null}
      onReload={vi.fn()} onNavigateWorkbench={vi.fn()} onEditRootFolder={onEditRootFolder} />;
    const view = render(renderFor(false));
    const edit = screen.getByRole("button", { name: "更换项目工作目录" });
    expect(edit.textContent).toContain(active.rootPath);
    fireEvent.click(edit);
    expect(onEditRootFolder).toHaveBeenCalledTimes(1);
    view.rerender(renderFor(true));
    expect(screen.queryByRole("button", { name: "更换项目工作目录" })).toBeNull();
    const path = screen.getByText(active.rootPath).closest(".d1-hero-path") as HTMLElement;
    expect(within(path).getByText("工作目录")).toBeTruthy();
  });

  it("未设置根目录：只有设置入口，不再并列一个同跳转的「项目设置」", () => {
    const onOpenSettings = vi.fn();
    renderHeader({ onOpenSettings });

    const actions = document.querySelector(".wb-header-project-actions") as HTMLElement;
    expect(within(actions).getAllByRole("button")).toHaveLength(1);
    const setRoot = within(actions).getByRole("button", { name: /设置根目录/ });
    expect(within(actions).queryByRole("button", { name: /项目设置/ })).toBeNull();
    expect(screen.getByText(/未设置根目录/)).toBeTruthy();
    fireEvent.click(setRoot);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("根目录存在：打开根目录与项目设置各执行自己的动作", () => {
    const onOpenSettings = vi.fn();
    const onOpenRootFolder = vi.fn();
    renderHeader({
      rootPath: "D:\\Novel",
      rootExists: true,
      onOpenSettings,
      onOpenRootFolder,
    });

    const actions = document.querySelector(".wb-header-project-actions") as HTMLElement;
    expect(within(actions).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(within(actions).getByRole("button", { name: /打开根目录/ }));
    expect(onOpenRootFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(within(actions).getByRole("button", { name: "打开项目设置" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("登记路径但目录失效：只给重新设置，不提供打开失效路径", () => {
    const onOpenSettings = vi.fn();
    const onOpenRootFolder = vi.fn();
    renderHeader({
      rootPath: "D:\\Missing",
      rootExists: false,
      onOpenSettings,
      onOpenRootFolder,
    });

    const actions = document.querySelector(".wb-header-project-actions") as HTMLElement;
    expect(within(actions).getAllByRole("button")).toHaveLength(1);
    expect(within(actions).queryByRole("button", { name: /打开根目录/ })).toBeNull();
    expect(within(actions).queryByRole("button", { name: /项目设置/ })).toBeNull();
    expect(within(actions).getByRole("button", { name: /重新设置根目录/ })).toBeTruthy();
    expect(screen.getByText(/根目录不存在/)).toBeTruthy();
    expect(onOpenRootFolder).not.toHaveBeenCalled();

    fireEvent.click(within(actions).getByRole("button", { name: /重新设置根目录/ }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});

describe("ProjectWorkspaceHeader · 窄窗口动作收敛", () => {
  it("窄窗口保留主要根目录操作，次级项目设置进入现有更多菜单且不重复", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 560 });
    const onOpenSettings = vi.fn();
    renderHeader({
      rootPath: "D:\\Novel",
      rootExists: true,
      onOpenSettings,
      onOpenRootFolder: vi.fn(),
    });

    const actions = document.querySelector(".wb-header-project-actions") as HTMLElement;
    expect(actions.getAttribute("data-compact")).toBe("true");
    expect(within(actions).getByRole("button", { name: /打开根目录/ })).toBeTruthy();
    expect(within(actions).queryByRole("button", { name: "打开项目设置" })).toBeNull();
    const more = within(actions).getByRole("button", { name: "更多项目操作" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");

    fireEvent.click(more);
    const menu = screen.getByRole("menu", { name: "更多项目操作" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /项目设置/ }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
