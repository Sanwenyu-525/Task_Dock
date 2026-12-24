/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { BookOpen } from "lucide-react";
import { describe, expect, it } from "vitest";
import { SceneReadonlyChip, SCENE_RO_PLACEHOLDER } from "./SceneReadonlyChip";

describe("SceneReadonlyChip 只读胶囊", () => {
  it("有值时渲染中性胶囊，文本与图标回显", () => {
    render(<SceneReadonlyChip icon={BookOpen} text="第二卷 / 第二章" />);
    const chip = screen.getByLabelText("第二卷 / 第二章");
    expect(chip.classList.contains("sc-ro-chip")).toBe(true);
    expect(chip.classList.contains("is-empty")).toBe(false);
    expect(screen.getByText("第二卷 / 第二章")).toBeTruthy();
  });

  it("空字符串走缺值虚线态并显示「暂未提供」", () => {
    render(<SceneReadonlyChip icon={BookOpen} text="" />);
    const chip = screen.getByLabelText(SCENE_RO_PLACEHOLDER);
    expect(chip.classList.contains("is-empty")).toBe(true);
    expect(screen.getByText(SCENE_RO_PLACEHOLDER)).toBeTruthy();
  });

  it("显式 empty 即使传入文本也按缺值态渲染", () => {
    const { container } = render(<SceneReadonlyChip icon={BookOpen} text="未上线" empty />);
    const chip = container.querySelector(".sc-ro-chip")!;
    expect(chip.classList.contains("is-empty")).toBe(true);
    expect(chip.getAttribute("aria-label")).toBe(SCENE_RO_PLACEHOLDER);
  });

  it("完整文本经 data-tip 委托，不使用原生 title", () => {
    render(<SceneReadonlyChip icon={BookOpen} text="长标题" tip="完整长标题" />);
    const chip = screen.getByLabelText("长标题");
    expect(chip.getAttribute("data-tip")).toBe("完整长标题");
    expect(chip.getAttribute("title")).toBeNull();
  });
});
