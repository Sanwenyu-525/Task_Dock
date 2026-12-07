/**
 * @vitest-environment jsdom
 */
//! 分节选择状态：默认全选、取消一节、全部取消、恢复全选。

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

  it("恢复所有节后删除覆盖，重新按整文件导入", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.toggle("f1", "s2", ALL));
    act(() => result.current.toggle("f1", "s2", ALL));
    expect(result.current.keysFor("f1")).toBeUndefined();
    expect(result.current.isSelected("f1", "s2")).toBe(true);
  });

  it("取消勾选文件时清理该文件的覆盖", () => {
    const { result } = renderHook(() => useSourceSectionSelection());
    act(() => result.current.toggle("f1", "s2", ALL));
    act(() => result.current.clearFile("f1"));
    expect(result.current.keysFor("f1")).toBeUndefined();
  });
});
