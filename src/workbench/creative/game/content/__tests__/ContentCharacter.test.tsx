/** @vitest-environment jsdom */
import {
  api,
  baseProps,
  detail,
  object,
  fields,
  designVersion,
} from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { designVersionDiff } from "../designVersionDiff";
import { formFromObject, pickTypeFields } from "../contentForm";

describe("角色对象复用内容工作台", () => {
  it("角色表单使用共享保存入口，只提交角色 schema 字段", async () => {
    render(<GameContentDialog {...baseProps} />);
    fireEvent.click(await screen.findByText("新建对象"));
    fireEvent.click(screen.getByLabelText("对象类型"));
    fireEvent.click(await screen.findByText("角色"));
    expect(screen.getByRole("heading", { name: "角色设计" })).toBeTruthy();
    expect(screen.queryByLabelText("所属系统")).toBeNull();
    expect(screen.queryByLabelText("添加参数")).toBeNull();
    fireEvent.change(screen.getByLabelText("对象名称"), {
      target: { value: "港口向导" },
    });
    fireEvent.change(screen.getByLabelText("角色定位"), {
      target: { value: "引导玩家熟悉城镇" },
    });
    fireEvent.change(screen.getByLabelText("角色动机"), {
      target: { value: "找回失散伙伴" },
    });
    fireEvent.change(screen.getByLabelText("角色背景"), {
      target: { value: "前船队领航员" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建对象" }));
    await waitFor(() => expect(api.gameContentSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentSave.mock.calls[0][0]).toMatchObject({
      objectType: "character",
      name: "港口向导",
      parentObjectId: null,
      parameterRows: [],
      fields: {
        characterRole: "引导玩家熟悉城镇",
        characterMotivation: "找回失散伙伴",
        characterBackground: "前船队领航员",
      },
    });
    expect(
      Object.keys(api.gameContentSave.mock.calls[0][0].fields),
    ).toHaveLength(3);
  });

  it("目录、对象头和设计资料呈现角色与其字段", async () => {
    const character = object({
      objectType: "character",
      name: "港口向导",
      fields: fields({
        characterRole: "城镇引导",
        characterMotivation: "寻找伙伴",
      }),
    });
    api.gameContentList.mockResolvedValue({ objects: [character], total: 1 });
    api.gameContentGet.mockResolvedValue(detail({ object: character }));
    render(<GameContentDialog {...baseProps} />);
    expect(
      (await screen.findByTestId("game-content-row")).textContent,
    ).toContain("角色");
    fireEvent.click(screen.getByText("港口向导"));
    expect(
      await screen.findByRole("heading", { name: "港口向导" }),
    ).toBeTruthy();
    expect(screen.getByText("角色定位")).toBeTruthy();
    expect(screen.getByText("寻找伙伴")).toBeTruthy();
    expect(screen.queryByLabelText("机制参数表")).toBeNull();
  });

  it("旧类型保存不带角色字段，也不添加缺省角色字段", () => {
    const previous = formFromObject(object());
    expect(pickTypeFields(previous)).toEqual({
      goal: "提供有节奏的近战体验",
      experience: "",
      rules: "",
      dependencies: "",
    });
    const systemWithExtraFields = formFromObject(
      object({ fields: fields({ characterRole: "不应混入系统" }) }),
    );
    expect(pickTypeFields(systemWithExtraFields)).not.toHaveProperty(
      "characterRole",
    );
  });

  it("版本对比识别左快照没有、右快照新增的角色字段及后续清空", () => {
    const left = designVersion(1);
    const right = {
      ...left,
      content: {
        ...left.content,
        fields: { ...left.content.fields, characterRole: "城镇引导" },
      },
    };
    expect(designVersionDiff(left, right)).toEqual([
      { label: "角色定位", left: "（空）", right: "城镇引导" },
    ]);
    expect(designVersionDiff(right, left)).toEqual([
      { label: "角色定位", left: "城镇引导", right: "（空）" },
    ]);
  });
});
