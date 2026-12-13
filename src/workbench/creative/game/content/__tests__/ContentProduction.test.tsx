/** @vitest-environment jsdom */
import {
  api,
  baseProps,
  asset,
  itemLink,
  implementationRef,
  openObjectView,
} from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Game content production", () => {
  it("详情展示关联事项与资源，并可解除关联", async () => {
    api.gameContentLinkList.mockResolvedValueOnce({
      links: [
        itemLink(),
        itemLink({
          id: "l2",
          targetKind: "asset",
          targetId: "a1",
          targetTitle: "闪避截图",
          targetSubtitle: "image",
          targetStatus: "available",
          targetPath: "C:\\fixtures\\dodge.png",
        }),
      ],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("工程与事项");

    const rows = await screen.findAllByTestId("game-content-link");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("程序：闪避判定");
    expect(rows[0].textContent).toContain("进行中");
    expect(rows[1].textContent).toContain("闪避截图");
    expect(rows[1].textContent).toContain("文件存在");

    fireEvent.click(screen.getAllByLabelText("解除关联")[0]);
    await waitFor(() =>
      expect(api.gameContentLinkDelete).toHaveBeenCalledWith("l1"),
    );
  });

  it("添加关联提交事项、资源类型与角色", async () => {
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");

    fireEvent.click(screen.getByLabelText("关联目标"));
    fireEvent.click(await screen.findByText("程序：闪避判定 · 灰盒"));
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "程序" },
    });
    fireEvent.click(screen.getByText("添加关联"));

    await waitFor(() =>
      expect(api.gameContentLinkCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentLinkCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      targetKind: "item",
      targetId: "i1",
      role: "程序",
    });
  });

  it("关联保存失败时保留已选目标与角色输入", async () => {
    api.gameContentLinkCreate.mockRejectedValueOnce(
      new Error("项目已归档，关联只读"),
    );
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");

    fireEvent.click(screen.getByLabelText("关联目标"));
    fireEvent.click(await screen.findByText("程序：闪避判定 · 灰盒"));
    fireEvent.change(screen.getByLabelText("关联角色"), {
      target: { value: "程序" },
    });
    fireEvent.click(screen.getByText("添加关联"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("项目已归档");
    expect((screen.getByLabelText("关联角色") as HTMLInputElement).value).toBe(
      "程序",
    );
    expect(screen.getByText("添加关联")).toBeTruthy();
  });

  it("详情展示工程实现引用，可用文件可打开且缺失文件禁用", async () => {
    const longPath = `项目资源/${"合成场景路径".repeat(24)}/闪避.cs`;
    api.gameContentImplementationList.mockResolvedValue({
      refs: [
        implementationRef({ targetPath: longPath }),
        implementationRef({
          id: "r2",
          assetId: "a2",
          targetTitle: "旧场景文件",
          targetPath: "",
          targetStatus: "missing",
          role: "旧关卡场景",
        }),
      ],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("工程与事项");

    const rows = await screen.findAllByTestId(
      "game-content-implementation-ref",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("程序源码");
    expect(rows[0].textContent).toContain("文件存在");
    expect(rows[0].textContent).toContain("闪避状态机");
    expect(rows[0].textContent).toContain("未绑定设计版本");
    expect(screen.getByText(longPath).closest("li")).toBe(rows[0]);
    expect(screen.getByText("未登记路径").closest("li")).toBe(rows[1]);
    expect(rows[1].textContent).toContain("文件缺失");

    const openButtons = screen.getAllByLabelText("打开工程实现文件");
    expect((openButtons[0] as HTMLButtonElement).disabled).toBe(false);
    expect((openButtons[1] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(openButtons[0]);
    await waitFor(() =>
      expect(api.gameContentImplementationOpen).toHaveBeenCalledWith("r1"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("implementation-notice").textContent).toContain(
        "返回后仍停留在当前对象",
      ),
    );

    fireEvent.click((await screen.findAllByLabelText("移除工程实现引用"))[0]);
    await waitFor(() =>
      expect(api.gameContentImplementationDelete).toHaveBeenCalledWith("r1"),
    );
  });

  it("添加工程实现引用提交类型、资源与角色", async () => {
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("工程与事项");

    fireEvent.click(screen.getByLabelText("实现类型"));
    fireEvent.click(await screen.findByText("配置"));
    fireEvent.click(screen.getByLabelText("实现资源"));
    fireEvent.click(await screen.findByText("闪避截图（图片）"));
    fireEvent.change(screen.getByLabelText("实现角色"), {
      target: { value: "战斗配置" },
    });
    fireEvent.click(screen.getByText("添加实现引用"));

    await waitFor(() =>
      expect(api.gameContentImplementationCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentImplementationCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      kind: "config",
      assetId: "a1",
      role: "战斗配置",
    });
  });

  it("工程引用列表未知时保留草稿，重试后只允许新资源", async () => {
    const second = { ...asset(), id: "a2", name: "战斗配置图" };
    api.gameAssetList.mockResolvedValue({ assets: [asset(), second] });
    render(<GameContentDialog {...baseProps} />);
    await openObjectView("工程与事项");
    const section = within(screen.getByRole("region", { name: "工程实现引用" }));
    const picker = section.getByRole("combobox", { name: "实现资源" });
    await waitFor(() => expect(picker.hasAttribute("disabled")).toBe(false));
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /闪避截图（图片）/ }));
    const role = section.getByRole<HTMLInputElement>("textbox", { name: "实现角色" });
    fireEvent.change(role, { target: { value: "保留原实现角色输入" } });
    const submit = section.getByRole<HTMLButtonElement>("button", { name: "添加实现引用" });
    expect(submit.disabled).toBe(false);

    api.gameContentImplementationList.mockRejectedValueOnce(new Error("暂时无法读取引用"));
    fireEvent.click(section.getByRole("button", { name: "刷新工程实现文件状态" }));
    await section.findByText("暂时无法读取引用");
    expect(picker.hasAttribute("disabled")).toBe(true);
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(api.gameContentImplementationCreate).not.toHaveBeenCalled();

    const recovered = { refs: [implementationRef()], total: 1 };
    let resolveRetry!: (value: typeof recovered) => void;
    api.gameContentImplementationList.mockReturnValueOnce(new Promise<typeof recovered>((resolve) => {
      resolveRetry = resolve;
    }));
    fireEvent.click(section.getByRole("button", { name: "重试" }));
    expect(picker.hasAttribute("disabled")).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(role.value).toBe("保留原实现角色输入");

    await act(async () => resolveRetry(recovered));
    expect(picker.textContent).toContain("闪避截图");
    expect(submit.disabled).toBe(true);
    fireEvent.click(picker);
    const occupied = await screen.findByRole("option", { name: /闪避截图（图片）/ });
    expect(occupied.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: /战斗配置图（图片）/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(api.gameContentImplementationCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ assetId: "a2", role: "保留原实现角色输入" }),
    ));
  });

  it("项目归档时工程实现区只读", async () => {
    render(<GameContentDialog {...baseProps} archived />);

    await openObjectView("工程与事项");

    expect(screen.getByText("项目已归档，工程实现引用只读。")).toBeTruthy();
    expect(screen.getByText("项目已归档，设计版本只读。")).toBeTruthy();
    expect(screen.queryByText("添加实现引用")).toBeNull();
    expect(screen.queryByText("保存设计快照")).toBeNull();
  });

  it("影响分析展示事项、资源、构建与测试计数", async () => {
    api.gameContentImpactAnalysis.mockResolvedValue({
      objectId: "o1",
      designVersionId: null,
      itemCount: 1,
      assetCount: 0,
      implementationCount: 0,
      buildCount: 1,
      testCount: 1,
      designVersionCount: 2,
      items: [itemLink()],
      assets: [],
      implementations: [],
      builds: [
        {
          id: "b1",
          target: "Windows",
          status: "success",
          builtAt: "2026-11-27T09:00:00+08:00",
          itemId: "i1",
        },
      ],
      tests: [
        {
          id: "t1",
          title: "闪避冷却回归",
          result: "failed",
          testedAt: "2026-11-27T09:00:00+08:00",
          buildId: "b1",
          itemId: "i1",
          defectCount: 2,
        },
      ],
    });
    render(<GameContentDialog {...baseProps} />);

    await openObjectView("工程与事项");

    const counts = await screen.findByTestId("game-content-impact-counts");
    expect(counts.textContent).toContain("设计版本 2");
    expect(counts.textContent).toContain("事项 1");
    expect(counts.textContent).toContain("构建 1");
    expect(counts.textContent).toContain("测试 1");
    expect(screen.getByText(/闪避冷却回归/)).toBeTruthy();
  });
});
