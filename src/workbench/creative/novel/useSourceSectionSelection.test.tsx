/**
 * @vitest-environment jsdom
 */
//! 分节选择状态：默认全选、按正文候选同步默认、手改后不被覆盖、取消/恢复。

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useSourceSectionSelection } from "./useSourceSectionSelection";

const ALL = ["s1", "s2", "s3"];

describe("useSourceSectionSelection", () => {
  it("默认整文件全选，不产生显式覆盖", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    expect(result.current.keysFor("f1")).toBeUndefined();
    expect(result.current.isSelected("f1", "s1")).toBe(true);
    expect(result.current.isEmpty("f1")).toBe(false);
    expect(result.current.hasExplicit("f1")).toBe(false);
  });

  it("预览默认只保留正文候选节；类型变化可更新默认，手动改判后不再被默认覆盖", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.syncDefaults("f1", ["s1", "s3"], ALL));
    expect(result.current.keysFor("f1")).toEqual(["s1", "s3"]);
    expect(result.current.isSelected("f1", "s2")).toBe(false);
    expect(result.current.hasExplicit("f1")).toBe(false);
    act(() => result.current.syncDefaults("f1", ["s1"], ALL));
    expect(result.current.keysFor("f1")).toEqual(["s1"]);
    act(() => result.current.toggle("f1", "s2", ALL));
    expect(result.current.keysFor("f1")).toEqual(["s1", "s2"]);
    act(() => result.current.syncDefaults("f1", ["s3"], ALL));
    expect(result.current.keysFor("f1")).toEqual(["s1", "s2"]);
  });

  it("用户手动勾选后，再次同步默认不会覆盖；切换分节类型可直接改选中态", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.setSectionSelected("f1", "s2", true, ALL));
    expect(result.current.isSelected("f1", "s2")).toBe(true);
    act(() => result.current.syncDefaults("f1", [], ALL));
    expect(result.current.isSelected("f1", "s2")).toBe(true);
    act(() => result.current.setSectionSelected("f1", "s1", false, ALL));
    expect(result.current.keysFor("f1")).toEqual(["s2", "s3"]);
  });

  it("取消一节后只提交剩余节，全部取消标记为空", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.toggle("f1", "s2", ALL));
    expect(result.current.keysFor("f1")).toEqual(["s1", "s3"]);
    expect(result.current.isSelected("f1", "s2")).toBe(false);
    expect(result.current.isEmpty("f1")).toBe(false);

    act(() => result.current.toggle("f1", "s1", ALL));
    act(() => result.current.toggle("f1", "s3", ALL));
    expect(result.current.keysFor("f1")).toEqual([]);
    expect(result.current.isEmpty("f1")).toBe(true);
  });

  it("恢复所有节后删除覆盖，重新按整文件导入但仍算手动显式选择", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.toggle("f1", "s2", ALL));
    act(() => result.current.toggle("f1", "s2", ALL));
    expect(result.current.keysFor("f1")).toBeUndefined();
    expect(result.current.isSelected("f1", "s2")).toBe(true);
    expect(result.current.hasExplicit("f1")).toBe(true);
  });

  it("取消勾选文件时清理该文件的覆盖与默认同步记录", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.toggle("f1", "s2", ALL));
    act(() => result.current.clearFile("f1"));
    expect(result.current.keysFor("f1")).toBeUndefined();
    expect(result.current.hasExplicit("f1")).toBe(false);
    act(() => result.current.syncDefaults("f1", [], ALL));
    expect(result.current.isEmpty("f1")).toBe(true);
  });
});
