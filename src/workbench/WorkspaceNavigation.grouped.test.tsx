/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceNavigation from "./WorkspaceNavigation";
import { defaultLayout, resolveModuleOrder, resolveNavGroups, WORKSPACE_PROFILES, type WorkspaceModuleId } from "../workspace/workspaceProfiles";

afterEach(cleanup);
const profile = WORKSPACE_PROFILES.novel;
const onSelectModule = vi.fn();
const onSelectGroup = vi.fn(async () => true);

function view(hiddenModules: WorkspaceModuleId[]) {
  const layout = { ...defaultLayout(profile), activeModule: "manuscript" as const, hiddenModules };
  const navGroups = resolveNavGroups(profile, layout);
  return <WorkspaceNavigation
    profile={profile}
    modules={resolveModuleOrder(profile, layout)}
    activeModule="manuscript"
    groupedNav
    navGroups={navGroups}
    activeGroup={navGroups.find(group => group.id === "manuscript") ?? null}
    navStatus="ready"
    onSelectModule={onSelectModule}
    onSelectGroup={onSelectGroup}
    onOpenLayoutEditor={vi.fn()}
    collapsed={false}
    onToggleCollapsed={vi.fn()}
  />;
}

it("布局恢复子模块时当前页不消失；当前组手动收起后普通刷新不强制展开", () => {
  onSelectGroup.mockClear(); onSelectModule.mockClear();
  const { rerender } = render(view(["scenePlanning"]));
  const group = () => screen.getByRole("button", { name: "写作工作台" });
  const aside = () => screen.getByRole("complementary", { name: "项目专属导航" });
  const current = () => Array.from(aside().querySelectorAll('[aria-current="page"]')).map(item => item.textContent);
  expect(group().getAttribute("aria-current")).toBe("page");
  expect(current()).toEqual(["写作工作台"]);

  rerender(view([]));  // 布局恢复场景入口：模块与当前路由不变，分组变为多子项。
  expect(group().getAttribute("aria-expanded")).toBe("true");
  const sub = screen.getByRole("navigation", { name: "写作工作台子模块" });
  expect(within(sub).getByRole("button", { name: "正文" }).getAttribute("aria-current")).toBe("page");
  expect(current()).toEqual(["正文"]);
  expect(group().getAttribute("aria-current")).toBeNull();

  fireEvent.click(group());
  expect(group().getAttribute("aria-expanded")).toBe("false");
  rerender(view([]));  // 重新解析同一布局，不应覆盖作者的主动折叠。
  expect(group().getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("navigation", { name: "写作工作台子模块" })).toBeNull();

  rerender(view(["scenePlanning"]));
  expect(current()).toEqual(["写作工作台"]);
  rerender(view([]));
  expect(group().getAttribute("aria-expanded")).toBe("true");
  expect(current()).toEqual(["正文"]);
  expect(onSelectGroup).not.toHaveBeenCalled();
  expect(onSelectModule).not.toHaveBeenCalled();
});
