// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTabStrip } from "../ui/useTabStrip";
import ClipboardWorkspaceSidebar from "./ClipboardWorkspace.Sidebar";

afterEach(cleanup);

describe("ClipboardWorkspaceSidebar 导航", () => {
  it("保留计数、清除选择回调和现有滑动线，筛选组不接入页面线", () => {
    const clearSelection = vi.fn();
    function Sidebar() {
      const [section, setSection] = useState<"items" | "groups">("items");
      const { stripRef, pillProps } = useTabStrip<HTMLDivElement>(section, { variant: "underline" });
      return (
        <ClipboardWorkspaceSidebar
          sideTabsRef={stripRef}
          sideTabsPill={pillProps}
          section={section}
          totalItems={1234}
          groupCount={27}
          itemCount={50}
          filters={{ kind: "all", search: "", favorite: false, sort: "recent" }}
          sourceOptions={[]}
          advancedFiltersOpen={false}
          advancedFilterCount={0}
          canResetFilters={false}
          onSetFilters={vi.fn()}
          onSetSection={setSection}
          onClearSelection={clearSelection}
          onToggleAdvanced={vi.fn()}
          onResetFilters={vi.fn()}
        />
      );
    }
    render(<Sidebar />);
    const track = screen.getByRole("tablist", { name: "剪贴板视图" });
    expect(track.classList.contains("ui-horizontal-tabs")).toBe(true);
    expect(track.getAttribute("data-tab-pill")).toBe("ready");
    expect(track.querySelectorAll('.ui-tab-pill[data-variant="underline"]')).toHaveLength(1);
    expect(screen.getByRole("tab", { name: /历史\s*1234/ }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: /分组\s*27/ }));
    expect(screen.getByRole("tab", { name: /分组\s*27/ }).getAttribute("aria-selected")).toBe("true");
    expect(clearSelection).toHaveBeenCalledTimes(1);
    expect(screen.getByText("当前 27 个分组")).toBeTruthy();
    expect(screen.getByRole("group", { name: "类型筛选" }).classList.contains("ui-horizontal-tabs")).toBe(false);
  });
});
