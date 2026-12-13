/** @vitest-environment jsdom */
import {
  api,
  baseProps,
  object,
  detail,
} from "./content/__tests__/fixtures";
import GameContentDialog from "./GameContentDialog";
import { validateGameContentParameterRows } from "./types";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Game content catalog", () => {
  it("加载目录并展示对象、类型与总数", async () => {
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() => expect(api.gameContentList).toHaveBeenCalledTimes(1));
    expect(api.gameContentList.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectType: null,
      keyword: null,
    });

    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
    expect(screen.getByText("系统")).toBeTruthy();
    expect(screen.getByTestId("game-content-total").textContent).toContain(
      "共 1 个对象",
    );
  });

  it("中文输入法确认候选不搜索，普通回车才提交已确认的文本", async () => {
    render(<GameContentDialog {...baseProps} />);
    await screen.findByText("战斗系统");
    const input = screen.getByRole("searchbox", { name: "搜索内容对象" });
    fireEvent.change(input, { target: { value: "zhandou" } });

    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(api.gameContentList).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(api.gameContentList).toHaveBeenCalledTimes(1);
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.gameContentList).toHaveBeenCalledTimes(1);
    fireEvent.compositionEnd(input, { data: "战斗" });

    fireEvent.change(input, { target: { value: " 战斗 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(api.gameContentList).toHaveBeenCalledTimes(2));
    expect(api.gameContentList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "战斗" }));
  });

  it("空目录展示空态与新建入口", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() =>
      expect(screen.getByText("还没有内容对象")).toBeTruthy(),
    );
    expect(screen.getByText("新建对象")).toBeTruthy();
  });

  it("项目归档时隐藏所有写入口", async () => {
    render(<GameContentDialog {...baseProps} archived />);

    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
    expect(screen.queryByText("新建对象")).toBeNull();
    expect(screen.getByText("（项目已归档，只读）")).toBeTruthy();
  });

  it("新建对象提交名称与结构化字段", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "闪避机制" },
    });
    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "提供位移规避" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectType: "system",
      name: "闪避机制",
      expectedRevision: null,
      fields: { goal: "提供位移规避" },
    });
  });

  it("详情展示三态与机制参数表", async () => {
    api.gameContentList.mockResolvedValue({
      objects: [object({ objectType: "mechanic", name: "闪避机制" })],
      total: 1,
    });
    api.gameContentGet.mockResolvedValue(
      detail({
        object: object({ objectType: "mechanic", name: "闪避机制" }),
        parameters: [
          {
            id: "param1",
            projectId: "p1",
            objectId: "o1",
            key: "cooldown",
            displayName: "闪避冷却",
            valueType: "seconds",
            unit: "s",
            defaultValue: "8",
            minValue: "2",
            maxValue: "20",
            formula: "",
            designReason: "给玩家留出反打窗口",
            verificationCriteria: "8 秒冷却下连续闪避不超过 1 次",
            sortOrder: 0,
            createdAt: "2026-11-27T09:00:00+08:00",
            updatedAt: "2026-11-27T09:00:00+08:00",
          },
        ],
      }),
    );
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("闪避机制"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    const statuses = screen.getByTestId("game-content-statuses").textContent;
    expect(statuses).toContain("设计：设计定稿");
    expect(statuses).toContain("实现：实现中");
    expect(statuses).toContain("验证：验证失败");
    const parameters = screen.getByTestId(
      "game-content-parameters",
    ).textContent;
    expect(parameters).toContain("闪避冷却");
    expect(parameters).toContain("秒 · s");
    expect(parameters).toContain("8 s");
  });

  it("机制表单提交三态与单位化参数行", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("机制"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "闪避机制" },
    });
    fireEvent.click(screen.getByText("添加参数"));
    fireEvent.change(screen.getByLabelText("参数 key 第 1 行"), {
      target: { value: "cooldown" },
    });
    fireEvent.change(screen.getByLabelText("参数显示名 第 1 行"), {
      target: { value: "闪避冷却" },
    });
    fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
    fireEvent.click(await screen.findByText("秒"));
    fireEvent.change(screen.getByLabelText("参数单位 第 1 行"), {
      target: { value: "s" },
    });
    fireEvent.change(screen.getByLabelText("参数默认值 第 1 行"), {
      target: { value: "8" },
    });
    fireEvent.change(screen.getByLabelText("参数最小值 第 1 行"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("参数最大值 第 1 行"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      objectType: "mechanic",
      name: "闪避机制",
      designStatus: "draft",
      implementationStatus: "not_started",
      verificationStatus: "not_tested",
      parameterRows: [
        {
          key: "cooldown",
          displayName: "闪避冷却",
          valueType: "seconds",
          unit: "s",
          defaultValue: "8",
          minValue: "2",
          maxValue: "20",
        },
      ],
    });
  });

  it.each([{ type: "布尔", value: "true" }, { type: "文本", value: "仅主机" }])(
    "$type 参数不显示上下界，切回数值时不恢复旧范围",
    async ({ type, value }) => {
      api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
      render(<GameContentDialog {...baseProps} />);
      fireEvent.click(await screen.findByText("新建对象"));
      fireEvent.click(screen.getByLabelText("对象类型"));
      fireEvent.click(await screen.findByText("机制"));
      fireEvent.click(screen.getByText("添加参数"));

      const min = "参数最小值 第 1 行";
      const max = "参数最大值 第 1 行";
      const defaultValue = screen.getByLabelText<HTMLInputElement>("参数默认值 第 1 行");
      fireEvent.change(screen.getByLabelText(min), { target: { value: "2" } });
      fireEvent.change(screen.getByLabelText(max), { target: { value: "20" } });
      fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
      fireEvent.click(await screen.findByRole("option", { name: type }));
      expect(screen.queryByLabelText(min)).toBeNull();
      expect(screen.queryByLabelText(max)).toBeNull();
      fireEvent.change(defaultValue, { target: { value } });

      fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
      fireEvent.click(await screen.findByRole("option", { name: "数值" }));
      expect(screen.getByLabelText<HTMLInputElement>(min).value).toBe("");
      expect(screen.getByLabelText<HTMLInputElement>(max).value).toBe("");
      expect(defaultValue.value).toBe(value);
    },
  );

  it("创建机制时布尔 true 与 false 都作为原值提交", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("机制"));
    fireEvent.change(screen.getByLabelText("对象名称"), { target: { value: "开关联动" } });

    for (const [index, value] of ["true", "false"].entries()) {
      const row = `第 ${index + 1} 行`;
      fireEvent.click(screen.getByText("添加参数"));
      fireEvent.change(screen.getByLabelText(`参数 key ${row}`), { target: { value: `switch_${index}` } });
      fireEvent.change(screen.getByLabelText(`参数显示名 ${row}`), { target: { value: `开关 ${index + 1}` } });
      fireEvent.click(screen.getByLabelText(`参数类型 ${row}`));
      fireEvent.click(await screen.findByRole("option", { name: "布尔" }));
      fireEvent.change(screen.getByLabelText(`参数默认值 ${row}`), { target: { value } });
    }

    fireEvent.click(screen.getByText("创建对象"));
    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      parameterRows: [
        { valueType: "boolean", defaultValue: "true", unit: "", minValue: "", maxValue: "" },
        { valueType: "boolean", defaultValue: "false", unit: "", minValue: "", maxValue: "" },
      ],
    });
  });

  it("布尔参数继续拒绝非布尔文本、范围与单位", () => {
    const row = {
      key: "enabled", displayName: "是否开启", valueType: "boolean" as const,
      defaultValue: "true", unit: "", minValue: "", maxValue: "",
      formula: "", designReason: "", verificationCriteria: "",
    };
    expect(validateGameContentParameterRows([{ ...row, defaultValue: "TRUE" }])).toContain("只能是 true 或 false");
    expect(validateGameContentParameterRows([{ ...row, defaultValue: "0" }])).toContain("只能是 true 或 false");
    expect(validateGameContentParameterRows([{ ...row, minValue: "0" }])).toContain("不能设置最小值或最大值");
    expect(validateGameContentParameterRows([{ ...row, maxValue: "1" }])).toContain("不能设置最小值或最大值");
    expect(validateGameContentParameterRows([{ ...row, unit: "s" }])).toContain("不能填写单位");
  });

  it("参数单位非法时前端阻止提交并保留输入", async () => {
    api.gameContentList.mockResolvedValue({ objects: [], total: 0 });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("机制"));
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "冷却机制" },
    });
    fireEvent.click(screen.getByText("添加参数"));
    fireEvent.change(screen.getByLabelText("参数 key 第 1 行"), {
      target: { value: "cooldown" },
    });
    fireEvent.change(screen.getByLabelText("参数显示名 第 1 行"), {
      target: { value: "冷却" },
    });
    fireEvent.click(screen.getByLabelText("参数类型 第 1 行"));
    fireEvent.click(await screen.findByText("秒"));
    fireEvent.change(screen.getByLabelText("参数单位 第 1 行"), {
      target: { value: "ms" },
    });
    fireEvent.change(screen.getByLabelText("参数默认值 第 1 行"), {
      target: { value: "8" },
    });
    fireEvent.click(screen.getByText("创建对象"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("秒类型参数单位必须为 s");
    expect(api.gameContentSave).not.toHaveBeenCalled();
    expect(
      (screen.getByLabelText("参数单位 第 1 行") as HTMLInputElement).value,
    ).toBe("ms");
  });

  it("打开详情展示字段、关系与子对象", async () => {
    api.gameContentGet.mockResolvedValue(
      detail({
        relations: [
          {
            id: "e1",
            projectId: "p1",
            sourceObjectId: "o1",
            targetObjectId: "o2",
            relationType: "uses_mechanic",
            note: "",
            createdAt: "2026-11-26T09:00:00+08:00",
            updatedAt: "2026-11-26T09:00:00+08:00",
          },
        ],
        children: [
          object({ id: "o2", objectType: "mechanic", name: "闪避机制" }),
        ],
      }),
    );
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));

    expect(screen.getByText("提供有节奏的近战体验")).toBeTruthy();
    expect(screen.getByTestId("game-content-relation").textContent).toContain(
      "使用机制",
    );
    expect(screen.getByText("包含的机制")).toBeTruthy();
  });

  it("添加关系时提交源对象、目标与类型", async () => {
    api.gameContentList.mockResolvedValue({
      objects: [
        object(),
        object({ id: "o2", objectType: "mechanic", name: "闪避机制" }),
      ],
      total: 2,
    });
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalled());

    fireEvent.click(screen.getByLabelText("关系目标对象"));
    fireEvent.click(await screen.findByText("闪避机制（机制）"));
    fireEvent.click(screen.getByText("添加关系"));

    await waitFor(() =>
      expect(api.gameContentRelationCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentRelationCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      sourceObjectId: "o1",
      targetObjectId: "o2",
      relationType: "uses_mechanic",
    });
  });

  it("编辑对象时携带 expectedRevision 与修改后的字段", async () => {
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
    fireEvent.click(screen.getByText("编辑"));

    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "提供有节奏的近战体验（已验收）" },
    });
    fireEvent.click(screen.getByText("保存修改"));

    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      id: "o1",
      expectedRevision: 1,
      objectType: "system",
      name: "战斗系统",
      fields: { goal: "提供有节奏的近战体验（已验收）" },
    });
    // 详情接口会带出全部字段（含空串），保存时只能提交本类型字段，否则后端按类型白名单拒绝。
    expect(Object.keys(api.gameContentSave.mock.calls[0][0].fields)).toEqual([
      "goal",
      "experience",
      "rules",
      "dependencies",
    ]);
  });

  it("保存失败时在表单内可见错误提示", async () => {
    api.gameContentSave.mockRejectedValueOnce(
      new Error("提交的字段与对象类型不匹配"),
    );
    render(<GameContentDialog {...baseProps} />);

    fireEvent.click(await screen.findByText("战斗系统"));
    await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
    fireEvent.click(screen.getByText("编辑"));

    fireEvent.change(screen.getByLabelText("系统目标"), {
      target: { value: "改过的目标" },
    });
    fireEvent.click(screen.getByText("保存修改"));

    const alert = await screen.findByTestId("game-content-action-error");
    expect(alert.textContent).toContain("提交的字段与对象类型不匹配");
    expect(screen.getByText("保存修改")).toBeTruthy();
  });

  it("目录加载失败展示错误并可重试", async () => {
    api.gameContentList
      .mockRejectedValueOnce(new Error("后端不可用"))
      .mockResolvedValueOnce({ objects: [object()], total: 1 });
    render(<GameContentDialog {...baseProps} />);

    await waitFor(() => expect(screen.getByText("后端不可用")).toBeTruthy());
    fireEvent.click(screen.getByText("重试"));

    await waitFor(() => expect(api.gameContentList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("战斗系统")).toBeTruthy());
  });
});
