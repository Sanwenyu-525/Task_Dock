/**
 * @vitest-environment jsdom
 *
 * V3.1.1 扫描阶段语义：prepare/parse 可取消，commit 明确不可取消。
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScanBanner } from "./ComponentLibraryPanel";

afterEach(() => cleanup());

describe("ScanBanner 阶段语义", () => {
  it("prepare 阶段显示取消扫描并回调", () => {
    const onCancel = vi.fn();
    render(
      <ScanBanner
        progress={{ phase: "prepare", done: 0, total: 1 }}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "取消扫描" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("提交阶段不可取消")).toBeNull();
  });

  it("parse 阶段仍可取消", () => {
    const onCancel = vi.fn();
    render(
      <ScanBanner
        progress={{ phase: "parse", done: 20, total: 100 }}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("button", { name: "取消扫描" })).toBeTruthy();
    expect(screen.getByText(/解析/)).toBeTruthy();
  });

  it("commit 阶段隐藏取消并提供不可取消说明", () => {
    const onCancel = vi.fn();
    render(
      <ScanBanner
        progress={{ phase: "commit", done: 100, total: 100 }}
        onCancel={onCancel}
      />,
    );
    expect(screen.queryByRole("button", { name: "取消扫描" })).toBeNull();
    expect(screen.getByText("提交阶段不可取消")).toBeTruthy();
    expect(screen.getByText(/提交索引（不可取消）/)).toBeTruthy();
  });
});
