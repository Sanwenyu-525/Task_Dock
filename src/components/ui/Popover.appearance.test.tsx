/**
 * @vitest-environment jsdom
 */
//! Popover 外观：island（B 大圆角浮岛）/ glass（C 柔光玻璃）只追加外观类，默认保持原样。
import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import Popover, { type PopoverAppearance } from "./Popover";

function Harness({ appearance, className }: { appearance?: PopoverAppearance; className?: string }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={anchorRef} type="button">打开弹层</button>
      <Popover
        open
        onOpenChange={() => {}}
        anchorRef={anchorRef}
        role="dialog"
        ariaLabel="示例弹层"
        {...(appearance ? { appearance } : {})}
        {...(className ? { className } : {})}
      >
        <span>弹层内容</span>
      </Popover>
    </div>
  );
}

afterEach(cleanup);

describe("Popover appearance", () => {
  it("默认不追加外观类；island / glass 分别追加对应类并保留 role 与 aria-label", () => {
    const { rerender } = render(<Harness />);
    let pop = screen.getByRole("dialog", { name: "示例弹层" });
    expect(pop.classList.contains("ui-popover")).toBe(true);
    expect(pop.classList.contains("ui-popover--island")).toBe(false);
    expect(pop.classList.contains("ui-popover--glass")).toBe(false);

    rerender(<Harness appearance="island" />);
    pop = screen.getByRole("dialog", { name: "示例弹层" });
    expect(pop.classList.contains("ui-popover--island")).toBe(true);
    expect(pop.classList.contains("ui-popover--glass")).toBe(false);

    rerender(<Harness appearance="glass" />);
    pop = screen.getByRole("dialog", { name: "示例弹层" });
    expect(pop.classList.contains("ui-popover--glass")).toBe(true);
    expect(pop.classList.contains("ui-popover--island")).toBe(false);
  });

  it("自定义 className 与外观类共存", () => {
    render(<Harness appearance="island" className="cl-demo-popover" />);
    const pop = screen.getByRole("dialog", { name: "示例弹层" });
    expect(pop.classList.contains("ui-popover--island")).toBe(true);
    expect(pop.classList.contains("cl-demo-popover")).toBe(true);
  });
});