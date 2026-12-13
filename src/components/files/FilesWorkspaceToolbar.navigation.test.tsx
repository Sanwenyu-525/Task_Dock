/** @vitest-environment jsdom */

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import FilesWorkspaceToolbar from "./FilesWorkspaceToolbar";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe("文件工作区横向切换分类", () => {
  it("作用域使用独立分段容器，文件/回收站显式接入页面导航，点击保持原事件", () => {
    const onScope = vi.fn();
    const onSource = vi.fn();
    render(
      <FilesWorkspaceToolbar source="files" project={{ name: "项目A" }} projectScoped onScope={onScope} onSource={onSource} />,
    );

    const scope = screen.getByRole("tablist", { name: "fw.scope.switchLabel" });
    const source = screen.getByRole("tablist", { name: "fw.recycle.sourceSwitch" });
    expect(scope.getAttribute("data-tab-appearance")).toBe("segmented");
    expect(scope.classList.contains("ui-horizontal-tabs")).toBe(false);
    expect(scope.classList.contains("fw-source-switch")).toBe(false);
    expect(source.classList.contains("ui-horizontal-tabs")).toBe(true);
    expect(source.getAttribute("data-tab-appearance")).toBeNull();
    expect(within(scope).getByRole("tab", { name: "fw.scope.project · 项目A" }).getAttribute("aria-selected")).toBe("true");
    expect(within(source).getByRole("tab", { name: "fw.recycle.sourceFiles" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(scope).getByRole("tab", { name: "fw.scope.global" }));
    fireEvent.click(within(source).getByRole("tab", { name: "fw.recycle.sourceRecycle" }));
    expect(onScope).toHaveBeenCalledWith("global");
    expect(onSource).toHaveBeenCalledWith("recycle");
  });

  it("两条轨道独立处理方向键、端点和焦点，保留已选业务状态", () => {
    const onScope = vi.fn();
    const onSource = vi.fn();
    function Host() {
      const [source, setSource] = useState<"files" | "recycle">("files");
      const [projectScoped, setProjectScoped] = useState(true);
      return <FilesWorkspaceToolbar source={source} project={{ name: "项目A" }} projectScoped={projectScoped}
        onScope={(next) => { onScope(next); setProjectScoped(next === "project"); }}
        onSource={(next) => { onSource(next); setSource(next); }} />;
    }
    render(<Host />);
    const project = screen.getByRole("tab", { name: "fw.scope.project · 项目A" });
    const global = screen.getByRole("tab", { name: "fw.scope.global" });
    const fileTab = screen.getByRole("tab", { name: "fw.recycle.sourceFiles" });
    const recycleTab = screen.getByRole("tab", { name: "fw.recycle.sourceRecycle" });
    expect([project.tabIndex, global.tabIndex, fileTab.tabIndex, recycleTab.tabIndex]).toEqual([0, -1, 0, -1]);

    project.focus();
    fireEvent.keyDown(project, { key: "ArrowRight" });
    expect(document.activeElement).toBe(global);
    expect(global.getAttribute("aria-selected")).toBe("true");
    expect(global.tabIndex).toBe(0);
    expect(project.tabIndex).toBe(-1);
    fireEvent.keyDown(global, { key: "End" });
    expect(onScope.mock.calls).toEqual([["global"]]);
    expect(onSource).not.toHaveBeenCalled();

    fileTab.focus();
    fireEvent.keyDown(fileTab, { key: "End" });
    expect(document.activeElement).toBe(recycleTab);
    expect(recycleTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tablist", { name: "fw.scope.switchLabel" })).toBeNull();
    fireEvent.keyDown(recycleTab, { key: "Home" });
    expect(document.activeElement).toBe(fileTab);
    expect(onSource.mock.calls).toEqual([["recycle"], ["files"]]);
    expect(screen.getByRole("tab", { name: "fw.scope.global" }).getAttribute("aria-selected")).toBe("true");
  });

  it("未选项目时保留项目段禁用行为", () => {
    const onScope = vi.fn();
    render(
      <FilesWorkspaceToolbar source="files" project={null} projectScoped={false} onScope={onScope} onSource={vi.fn()} />,
    );
    const project = screen.getByRole("tab", { name: "fw.scope.project" });
    expect((project as HTMLButtonElement).disabled).toBe(true);
    const global = screen.getByRole("tab", { name: "fw.scope.global" });
    global.focus();
    fireEvent.keyDown(global, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(global);
    expect(global.tabIndex).toBe(0);
    expect(project.tabIndex).toBe(-1);
    fireEvent.click(project);
    expect(onScope).not.toHaveBeenCalled();
  });

  it("回收站保留长项目名与工具入口，项目名有独立截断容器", () => {
    const name = "用于验证标题栏空间的较长项目名称";
    render(
      <FilesWorkspaceToolbar source="recycle" project={{ name, rootPath: "D:\\projects\\a" }} projectScoped onScope={vi.fn()} onSource={vi.fn()}>
        <div className="fw-toolbar-actions"><button type="button">操作</button></div>
      </FilesWorkspaceToolbar>,
    );
    expect(screen.queryByRole("tablist", { name: "fw.scope.switchLabel" })).toBeNull();
    expect(screen.getByText(name).className).toBe("fw-toolbar-project-name");
    expect(screen.getByRole("button", { name: "操作" }).closest(".fw-toolbar-actions")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "fw.recycle.sourceRecycle" }).getAttribute("aria-selected")).toBe("true");
  });
});
