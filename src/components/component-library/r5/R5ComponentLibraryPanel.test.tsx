/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ComponentLibraryPanel", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "classic-mock" }, "经典工程工作台") };
});
vi.mock("../StyleLibraryPanel", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "styles-mock" }, "风格库面板") };
});
vi.mock("../ProposalPreviewPanel", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "lab-mock" }, "方案工作台面板") };
});

import R5ComponentLibraryPanel from "./R5ComponentLibraryPanel";
import { useGlobalSearchStore } from "../../../store/useGlobalSearchStore";

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  useGlobalSearchStore.setState({ pendingLocate: null });
});

afterEach(() => cleanup());

describe("组件库 R5 探索版项目实现", () => {
  it("目录、搜索、详情七页签与参数调试贯通", async () => {
    render(<R5ComponentLibraryPanel />);
    expect(screen.getByTestId("r5-root")).toBeTruthy();
    expect(document.querySelectorAll(".asset2").length).toBe(7);

    const search = screen.getByLabelText("搜索资产") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Select" } });
    await waitFor(() => expect(document.querySelectorAll(".asset2").length).toBe(1));
    expect(document.querySelector(".asset2")?.getAttribute("data-asset-name")).toBe("Select");

    fireEvent.click(screen.getByLabelText("查看 Select 详情"));
    expect(screen.getByTestId("r5-detail").getAttribute("data-asset")).toBe("Select");
    expect(screen.getByTestId("r5-examples")).toBeTruthy();

    // 收藏切换与最近查看记录
    fireEvent.click(screen.getByRole("button", { name: /^收藏$/ }));
    expect(screen.getByRole("button", { name: "已收藏" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("r5-detail").querySelector(".r2-back") as HTMLButtonElement);
    expect(screen.getByTestId("r5-catalog")).toBeTruthy();

    // 重新打开进入详情，切到参数调试
    fireEvent.change(screen.getByLabelText("搜索资产"), { target: { value: "Select" } });
    fireEvent.click(screen.getByLabelText("查看 Select 详情"));
    fireEvent.click(screen.getByRole("tab", { name: "参数调试" }));
    const pg = screen.getByTestId("r5-playground");
    expect(pg.getAttribute("data-pg-key")).toBe("select");
    expect(screen.getByTestId("r5-pg-diff").textContent).toContain("已修改 0 项");
    const initialCode = screen.getByTestId("r5-pg-code").textContent;

    const controls = screen.getByTestId("r5-pg-controls");
    const currentSelect = within(controls).getByDisplayValue("P2 · 中") as HTMLSelectElement;
    fireEvent.change(currentSelect, { target: { value: "p3" } });
    await waitFor(() => expect(screen.getByTestId("r5-pg-diff").textContent).toContain("已修改 1 项"));
    expect(screen.getByTestId("r5-pg-code").textContent).not.toBe(initialCode);

    // 其他页签均可渲染
    for (const [tab, testId] of [["示例", "r5-examples"], ["设计契约", "r5-spec"], ["代码与 API", "r5-api"], ["使用指南", "r5-docs"], ["复用提示词", "r5-prompt"], ["更新日志", "r5-changelog"]] as const) {
      fireEvent.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByTestId(testId)).toBeTruthy();
      if (tab === "复用提示词") {
        expect(screen.getByTestId("r5-prompt-text").textContent).toContain("Select");
      }
    }
  });

  it("收藏、最近查看、来源切换与模式库/规范/风格库/方案工作台", async () => {
    render(<R5ComponentLibraryPanel />);
    fireEvent.click(screen.getByLabelText("收藏 Button"));
    expect(screen.getByRole("button", { name: /我的收藏/ }).textContent).toContain("1");

    fireEvent.click(screen.getByRole("button", { name: /我的收藏/ }));
    expect(document.querySelectorAll(".asset2").length).toBe(1);
    expect(document.querySelector(".asset2")?.getAttribute("data-asset-name")).toBe("Button");

    fireEvent.click(screen.getByRole("button", { name: /返回组件资产/ }));
    fireEvent.click(screen.getByLabelText("查看 Button 详情"));
    fireEvent.click(screen.getByTestId("r5-detail").querySelector(".r2-back") as HTMLButtonElement);
    fireEvent.click(screen.getByRole("button", { name: /最近查看/ }));
    expect(document.querySelectorAll(".asset2").length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /返回组件资产/ }));

    // 来源切换为本地工程示例数据（排除 设计 Token，过滤 id>=11 且 !=13）
    fireEvent.change(screen.getByLabelText("资产来源"), { target: { value: "local" } });
    expect((screen.getByLabelText("资产来源") as HTMLSelectElement).value).toBe("local");
    expect(screen.getByText("本地工程资产").textContent).toBeTruthy();
    fireEvent.change(screen.getByLabelText("资产类型"), { target: { value: "工程组件" } });
    await waitFor(() => expect(document.querySelectorAll(".asset2").length).toBeGreaterThan(0));

    // 模式库：新建记录写回列表
    fireEvent.click(screen.getByRole("button", { name: /^模式库$/ }));
    expect(screen.getByTestId("r5-patterns")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /新建记录/ }));
    fireEvent.change(screen.getByLabelText("记录名称"), { target: { value: "发布流程" } });
    fireEvent.click(screen.getByRole("button", { name: /^创建$/ }));
    await waitFor(() => expect(screen.getByText("发布流程")).toBeTruthy());

    // 设计规范：切换分组与分类
    fireEvent.click(screen.getByRole("button", { name: /^设计规范$/ }));
    expect(screen.getByTestId("r5-tokens")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /操作与状态/ }));
    fireEvent.click(screen.getByRole("tab", { name: "表单与输入" }));
    expect(screen.getByText("真实表单校验")).toBeTruthy();

    // 风格库、方案工作台复用现有面板
    fireEvent.click(screen.getByRole("button", { name: /^风格库$/ }));
    expect(screen.getByTestId("styles-mock")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^方案工作台$/ }));
    expect(screen.getByTestId("lab-mock")).toBeTruthy();
  });

  it("保留经典工程工作台入口，并承接全局搜索定位", async () => {
    render(<R5ComponentLibraryPanel />);
    fireEvent.click(screen.getByRole("button", { name: /工程工作台/ }));
    expect(screen.getByTestId("classic-mock")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /返回探索版/ }));
    expect(screen.getByTestId("r5-root")).toBeTruthy();

    useGlobalSearchStore.setState({
      pendingLocate: {
        category: "components",
        id: "taskdock:src/components/Toast.tsx#Toast",
        kind: "component",
        parentId: null,
        workspaceProjectId: null,
        keyword: "Toast",
        token: 21,
      },
    });
    await waitFor(() => expect(screen.getByTestId("classic-mock")).toBeTruthy());
    // 新壳不消费定位意图，留给经典面板精确选择目标
    expect(useGlobalSearchStore.getState().pendingLocate?.keyword).toBe("Toast");
  });
});