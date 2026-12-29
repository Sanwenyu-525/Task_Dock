/**
 * @vitest-environment jsdom
 *
 * 真实组件交互测试：每个场景都渲染生产组件与真实弹层，不复制样式或行为。
 * 断言同时覆盖受控值变化与用户可见的事件日志。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";

import { BUILTIN_MANIFEST } from "../../../lib/componentLibrary/builtinManifest.generated";
import PreviewStage from "./PreviewStage";
import { PreviewHost } from "./PreviewHost";
import { PreviewErrorBoundary } from "./PreviewStage";
import { PREVIEW_REGISTRY, findScenario } from "./registry";

afterEach(() => cleanup());

function meta(name: string) {
  const component = BUILTIN_MANIFEST.components.find((item) => item.name === name);
  if (!component) throw new Error(`missing component meta: ${name}`);
  return component;
}

function feedbackText(): string {
  return document.querySelector(".cl-preview-feedback")?.textContent ?? "";
}

async function renderScenario(name: string, scenarioId: string) {
  const utils = render(<ScenarioHarness name={name} scenarioId={scenarioId} />);
  await waitFor(() => expect(document.querySelector(".cl-preview-loading")).toBeNull());
  return utils;
}

/** 预览实例的真实受控状态：模拟 PreviewWorkbench 的 values 回写。 */
function ScenarioHarness({ name, scenarioId }: { name: string; scenarioId: string }) {
  const entry = Object.values(PREVIEW_REGISTRY).find((item) => item.name === name);
  if (!entry) throw new Error(`missing preview entry: ${name}`);
  const scenario = findScenario(entry, scenarioId);
  const [values, setValues] = useState<Record<string, unknown>>(scenario.initialProps);
  return (
    <PreviewStage
      entry={entry}
      component={meta(name)}
      scenario={scenario}
      props={{ ...scenario.initialProps, ...values }}
      onPropChange={(prop, next) => setValues((prev) => ({ ...prev, [prop]: next }))}
      size="auto"
      showFeedback
    />
  );
}

describe("真实组件交互", () => {
  it("Select：展开、选择并写回受控值", async () => {
    await renderScenario("Select", "default");
    fireEvent.click(screen.getByRole("combobox", { name: "选择尺寸" }));
    fireEvent.click(await screen.findByRole("option", { name: "标准" }));
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "选择尺寸" }).textContent).toContain("标准");
      expect(feedbackText()).toContain("onChange → md");
    });
  });

  it("Combobox：输入检索词后选择", async () => {
    await renderScenario("Combobox", "default");
    const input = screen.getByRole("combobox", { name: "搜索尺寸" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "宽" } });
    fireEvent.click(await screen.findByRole("option", { name: "宽松" }));
    await waitFor(() => {
      expect(input).toHaveProperty("value", "宽松");
      expect(feedbackText()).toContain("onChange → lg");
    });
  });

  it("NumberInput：加、减与范围边界", async () => {
    await renderScenario("NumberInput", "default");
    const input = screen.getByRole("spinbutton", { name: "数量" }) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "增加" }));
    await waitFor(() => expect(input.value).toBe("4"));
    fireEvent.click(screen.getByRole("button", { name: "减少" }));
    await waitFor(() => {
      expect(input.value).toBe("3");
      expect(feedbackText()).toContain("onChange → 3");
    });
  });

  it("SearchField：输入后清空", async () => {
    await renderScenario("SearchField", "empty");
    const input = screen.getByRole("textbox", { name: "示例搜索框" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "组件" } });
    fireEvent.click(await screen.findByRole("button", { name: "清除搜索" }));
    await waitFor(() => {
      expect(input.value).toBe("");
      expect(feedbackText()).toContain("onClear → 已清空");
    });
  });

  it("DatePicker：展开真实日历并选择日期", async () => {
    await renderScenario("DatePicker", "selected");
    fireEvent.click(document.querySelector(".ui-dp-toggle") as HTMLElement);
    const day = await screen.findByRole("button", { name: "2026-11-20" });
    fireEvent.click(day);
    await waitFor(() => {
      expect(document.querySelector(".ui-dp-input")).toHaveProperty("value", "2026-11-20");
      expect(feedbackText()).toContain("onChange → 2026-11-20");
    });
  });

  it("DateTimePicker：展开真实面板并直接输入日期时间", async () => {
    await renderScenario("DateTimePicker", "selected");
    fireEvent.click(screen.getByRole("button", { name: "选择时间" }));
    const dialog = await screen.findByRole("dialog", { name: "选择时间" });
    const input = within(dialog).getByRole("textbox", { name: /可直接输入/ });
    fireEvent.change(input, { target: { value: "2026-11-30 21:45" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "选择时间" }).textContent).toContain("2026-11-30 21:45");
      expect(feedbackText()).toContain("onChange → 2026-11-30T21:45");
    });
  });

  it("Checkbox / Switch：切换并写回 checked", async () => {
    await renderScenario("Checkbox", "unchecked");
    fireEvent.click(screen.getByRole("checkbox", { name: "启用通知" }));
    await waitFor(() => expect(feedbackText()).toContain("onChange → true"));

    cleanup();
    await renderScenario("Switch", "on");
    fireEvent.click(screen.getByRole("switch", { name: "自动保存" }));
    await waitFor(() => expect(feedbackText()).toContain("onChange → false"));
  });

  it("Dialog：打开、关闭与 Escape", async () => {
    await renderScenario("Dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "打开对话框" }));
    const dialog = await screen.findByRole("dialog", { name: "示例对话框" });
    expect(dialog).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "示例对话框" })).toBeNull();
      expect(feedbackText()).toContain("对话框已关闭");
    });
  });

  it("ConfirmDialog：确认与取消都有结果", async () => {
    await renderScenario("ConfirmDialog", "danger");
    fireEvent.click(screen.getByRole("button", { name: "删除索引" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(feedbackText()).toContain("已确认：索引删除演示完成");
    });

    cleanup();
    await renderScenario("ConfirmDialog", "danger");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(feedbackText()).toContain("已取消确认");
    });
  });

  it("PromptDialog：默认场景关闭，点击输入框不会让弹窗消失", async () => {
    const entry = Object.values(PREVIEW_REGISTRY).find((item) => item.name === "PromptDialog");
    // 卡片缩略图用默认场景：必须是关闭态，否则 open:true 的 fixed 遮罩会铺满整页且点击穿透到卡片。
    expect(entry?.scenarios[0].scenarioId).toBe("closed");

    await renderScenario("PromptDialog", "closed");
    expect(screen.queryByRole("dialog", { name: "重命名工作区" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重命名工作区" }));
    const dialog = await screen.findByRole("dialog", { name: "重命名工作区" });
    const input = within(dialog).getByRole("textbox", { name: "重命名工作区" });
    fireEvent.mouseDown(input);
    fireEvent.focus(input);
    fireEvent.click(input);
    expect(screen.getByRole("dialog", { name: "重命名工作区" })).toBe(dialog);
    expect(feedbackText()).not.toContain("输入对话框已关闭");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "重命名工作区" })).toBeNull());
    expect(feedbackText()).toContain("输入对话框已关闭");
  });

  it("Popover：触发按钮绑定 anchorRef，外部点击与 Escape 关闭", async () => {
    const { container } = await renderScenario("Popover", "closed");
    const trigger = screen.getByRole("button", { name: "打开弹层" });
    expect(container.querySelector(".cl-demo-pop-anchor")?.contains(trigger)).toBe(true);
    fireEvent.click(trigger);
    const popover = await screen.findByRole("dialog", { name: "示例弹层" });
    expect(popover).toBeTruthy();
    expect(document.querySelector(".cl-preview-portal-host")?.contains(popover)).toBe(true);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "示例弹层" })).toBeNull());
    expect(feedbackText()).toContain("弹层已关闭");

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "示例弹层" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "示例弹层" })).toBeNull());
  });

  it("DropdownMenu：菜单项执行并记录", async () => {
    await renderScenario("DropdownMenu", "default");
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = await screen.findByRole("menu", { name: "示例菜单" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    await waitFor(() => expect(feedbackText()).toContain("菜单项「重命名」已执行"));
  });

  it("SplitButton：主操作和菜单都有可见结果", async () => {
    await renderScenario("SplitButton", "secondary");
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(feedbackText()).toContain("快捷操作：已创建草稿"));
    expect(document.querySelector(".cl-demo-status")?.textContent).toContain("已创建草稿");

    fireEvent.click(screen.getByRole("button", { name: "更多新建方式" }));
    const menu = await screen.findByRole("menu", { name: "示例菜单" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "复制一份" }));
    await waitFor(() => {
      expect(feedbackText()).toContain("快捷菜单：复制一份");
      expect(document.querySelector(".cl-demo-status")?.textContent).toContain("已选择「复制一份」");
    });
  });

  it("Tooltip：悬停显示，移出关闭；聚焦也可触发", async () => {
    await renderScenario("Tooltip", "top");
    fireEvent.mouseEnter(screen.getByText("悬停查看提示"));
    expect((await screen.findByRole("tooltip")).textContent).toContain("提示文案");
    fireEvent.mouseLeave(screen.getByText("悬停查看提示"));
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

    cleanup();
    await renderScenario("Tooltip", "bottom-button");
    fireEvent.focus(screen.getByRole("button", { name: "聚焦或悬停查看提示" }));
    expect((await screen.findByRole("tooltip")).textContent).toContain("保存当前修改");
  });

  it("SectionTabs：切换分页并更新面板", async () => {
    await renderScenario("SectionTabs", "default");
    fireEvent.click(screen.getByRole("tab", { name: "设计规范" }));
    await waitFor(() => {
      expect(document.querySelector(".cl-demo-status")?.textContent).toContain("设计规范");
      expect(feedbackText()).toContain("分页切换为「设计规范」");
    });
  });

  it("SectionNavigation：切换模块", async () => {
    await renderScenario("SectionNavigation", "horizontal");
    fireEvent.click(screen.getByRole("button", { name: "使用位置" }));
    await waitFor(() => {
      expect(document.querySelector(".cl-demo-status")?.textContent).toContain("使用位置");
      expect(feedbackText()).toContain("导航切换到「使用位置」");
    });
  });

  it("CollapsibleSection：展开与收起", async () => {
    await renderScenario("CollapsibleSection", "collapsed");
    const toggle = screen.getByRole("button", { name: /解析说明/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(feedbackText()).toContain("分组已展开");
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
  });

  it("ChapterRow：点击章节行切换当前章（描边胶囊外观）", async () => {
    await renderScenario("ChapterRow", "outline");
    const current = () => document.querySelector('.ui-chapter-row[data-current="true"]')?.textContent ?? "";
    expect(current()).toContain("番外 旧港来信");
    fireEvent.click(screen.getByRole("button", { name: /第三章 雾中来客/ }));
    await waitFor(() => {
      expect(current()).toContain("第三章 雾中来客");
      expect(feedbackText()).toContain("当前章切换到「第三章 雾中来客」");
      expect(document.querySelector(".cl-demo-status")?.textContent).toContain("第三章 雾中来客");
    });
  });

  it("VolumeRow：折叠含当前章的卷行后出现弱提示，再展开提示消失", async () => {
    await renderScenario("VolumeRow", "round-base");
    const row = screen.getByRole("button", { name: /未分卷 \/ 分卷未知/ });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.getAttribute("data-active")).toBe("true");
    expect(row.querySelector(".ui-volume-row-hint")).toBeNull();

    fireEvent.click(row);
    await waitFor(() => {
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(row.getAttribute("data-open")).toBe("false");
      expect(row.querySelector(".ui-volume-row-hint")?.textContent).toBe("（含当前章）");
      expect(feedbackText()).toContain("卷「未分卷 / 分卷未知」已折叠");
      expect(document.querySelector(".cl-demo-status")?.textContent).toContain("折叠");
    });

    fireEvent.click(row);
    await waitFor(() => {
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(row.querySelector(".ui-volume-row-hint")).toBeNull();
      expect(feedbackText()).toContain("卷「未分卷 / 分卷未知」已展开");
    });
  });

  it("EmptyState / PageHeader / DataCard：action 插槽有可见反馈", async () => {
    await renderScenario("EmptyState", "basic");
    fireEvent.click(screen.getByRole("button", { name: "接入项目" }));
    await waitFor(() => expect(feedbackText()).toContain("空态主操作：接入项目"));

    cleanup();
    await renderScenario("PageHeader", "with-actions");
    fireEvent.click(screen.getByRole("button", { name: "刷新索引" }));
    await waitFor(() => expect(feedbackText()).toContain("页面次操作：刷新索引"));

    cleanup();
    await renderScenario("DataCard", "with-action");
    fireEvent.click(screen.getByRole("button", { name: "明细" }));
    await waitFor(() => expect(feedbackText()).toContain("数据卡入口：查看明细"));
  });

  it("两个预览实例状态隔离", async () => {
    const { container } = render(
      <>
        <ScenarioHarness name="Select" scenarioId="default" />
        <ScenarioHarness name="Select" scenarioId="default" />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('[role="combobox"]').length).toBe(2));
    const triggers = [...container.querySelectorAll<HTMLElement>('[role="combobox"]')];
    fireEvent.click(triggers[0]);
    fireEvent.click(await screen.findByRole("option", { name: "标准" }));
    await waitFor(() => expect(triggers[0].textContent).toContain("标准"));
    expect(triggers[1].textContent).not.toContain("标准");
  });
});

describe("预览错误隔离", () => {
  it("一个预览抛错不会影响另一个预览", () => {
    function Boom(): never {
      throw new Error("boom");
    }
    render(
      <>
        <PreviewErrorBoundary componentName="Bad">
          <Boom />
        </PreviewErrorBoundary>
        <PreviewErrorBoundary componentName="Good">
          <span>另一个预览正常</span>
        </PreviewErrorBoundary>
      </>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Bad");
    expect(screen.getByText("另一个预览正常")).toBeTruthy();
  });

  it("同页明暗预览实例主题相互隔离，不写应用根主题", () => {
    document.documentElement.dataset.theme = "light";
    render(
      <>
        <PreviewHost size="standard" theme="light">
          <span data-testid="light-preview">明亮</span>
        </PreviewHost>
        <PreviewHost size="standard" theme="dark">
          <span data-testid="dark-preview">暗色</span>
        </PreviewHost>
      </>,
    );
    const lightHost = screen.getByTestId("light-preview").closest(".cl-preview-host");
    const darkHost = screen.getByTestId("dark-preview").closest(".cl-preview-host");
    expect(lightHost?.getAttribute("data-theme")).toBe("light");
    expect(darkHost?.getAttribute("data-theme")).toBe("dark");
    expect(lightHost?.classList.contains("cl-preview-theme-scope")).toBe(true);
    expect(darkHost?.classList.contains("cl-preview-theme-scope")).toBe(true);
    expect(document.documentElement.dataset.theme).toBe("light");
    delete document.documentElement.dataset.theme;
  });
});
