/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useManuscriptDirectory } from "./useManuscriptDirectory";

it("全书和卷内位置使用完整目录，题面编号、筛选、未分卷不改变原序", () => {
  const volumes = ["甲", "乙"].map((title, i) => ({ id: title, title, sortOrder: i }));
  const chapters = [
    { id: "c", volumeId: null, title: "番外" },
    { id: "b", volumeId: "乙", title: "第九章 归航" },
    { id: "a", volumeId: "甲", title: "第二章 灯塔" },
  ].map(row => ({ ...row, projectId: "p", sortOrder: 0, createdAt: "", updatedAt: "", wordCount: 0 }));
  const { result, rerender } = renderHook((query: string) =>
    useManuscriptDirectory("p", volumes, chapters, "b", query, new Set(["乙"])), { initialProps: "全书第 二 章" });
  const ids = () => result.current.pageGroups.flatMap(group => group.rows.map(row => row.id));
  expect(ids()).toEqual(["b"]);
  rerender("卷内１");
  expect(ids()).toEqual(["a", "b"]);
  rerender("全书3");
  expect(ids()).toEqual(["c"]);
  expect(result.current.chapterPosition).toEqual({ volumeTitle: "乙", unfiled: false, volumeOrdinal: 1, bookOrdinal: 2 });
  rerender("2");
  expect(ids()).toEqual(["a"]);
  rerender("卷内第 2 章");
  expect(ids()).toEqual([]);
});

it("大量空卷也受展示额度限制，最后卷可通过搜索找到", () => {
  const volumes = Array.from({ length: 5001 }, (_, index) => ({
    id: `v${index}`, projectId: "p", title: `卷 ${index}`, sortOrder: index, createdAt: "t", updatedAt: "t",
  }));
  const { result, rerender } = renderHook(({ query }) => useManuscriptDirectory("p", volumes, [], null, query, new Set()), {
    initialProps: { query: "" },
  });
  expect(result.current.pageGroups).toHaveLength(100);
  act(() => result.current.setPage(result.current.pageCount - 1));
  expect(result.current.pageGroups.map(group => group.volume?.id)).toEqual(["v5000"]);
  rerender({ query: "卷 5000" });
  expect(result.current.pageGroups.map(group => group.volume?.id)).toEqual(["v5000"]);
});

it("选择折叠卷里的章时等待展开后定位，手动翻页和搜索不重置选章页", () => {
  const volume = { id: "v", projectId: "p", title: "第一卷", sortOrder: 0, createdAt: "t", updatedAt: "t" };
  const chapters = Array.from({ length: 5001 }, (_, index) => ({
    ...volume, id: `c${index}`, volumeId: "v", wordCount: 1, title: `章 ${index}`, sortOrder: index,
  }));
  const { result, rerender } = renderHook(({ selected, collapsed, query }) =>
    useManuscriptDirectory("p", [volume], chapters, selected, query, collapsed), {
    initialProps: { selected: "c0", collapsed: new Set<string>(), query: "" },
  });
  rerender({ selected: "c5000", collapsed: new Set(["v"]), query: "" });
  expect(result.current.page).toBe(0);
  rerender({ selected: "c5000", collapsed: new Set(), query: "" });
  expect(result.current.page).toBe(50);
  act(() => result.current.setPage(0));
  expect(result.current.page).toBe(0);
  rerender({ selected: "c5000", collapsed: new Set(), query: "章" });
  expect(result.current.page).toBe(0);
});

it("搜索打开末章后清空查询回到该章目录页，改查询从匹配首屏开始且手动翻页不被抢回", () => {
  const volume = { id: "v", projectId: "p", title: "第一卷", sortOrder: 0, createdAt: "t", updatedAt: "t" };
  const chapters = Array.from({ length: 5122 }, (_, index) => ({
    ...volume, id: `c${index}`, volumeId: "v", wordCount: 1, title: `第 ${index + 1} 章`, sortOrder: index,
  }));
  const collapsed = new Set<string>();
  const { result, rerender } = renderHook(({ selected, query }) =>
    useManuscriptDirectory("p", [volume], chapters, selected, query, collapsed), {
    initialProps: { selected: "c0", query: "" },
  });
  rerender({ selected: "c0", query: "5122" });
  rerender({ selected: "c5121", query: "5122" });
  expect(result.current.pageGroups.flatMap(group => group.rows.map(row => row.id))).toEqual(["c5121"]);
  rerender({ selected: "c5121", query: "" });
  expect(result.current.page).toBe(51);
  expect(result.current.pageGroups.flatMap(group => group.rows).some(row => row.id === "c5121")).toBe(true);
  rerender({ selected: "c5121", query: "章" });
  expect(result.current.page).toBe(0);
  act(() => result.current.setPage(3));
  rerender({ selected: "c5121", query: "章" });
  expect(result.current.page).toBe(3);
  rerender({ selected: "c5121", query: "第一卷" });
  expect(result.current.page).toBe(0);
});

it.each([null, "c100"])("清空查询但选章不可见时回到首屏，不展开手动折叠卷：%s", selected => {
  const volume = { id: "v", projectId: "p", title: "第一卷", sortOrder: 0, createdAt: "t", updatedAt: "t" };
  const chapters = Array.from({ length: 201 }, (_, index) => ({
    ...volume, id: `c${index}`, volumeId: "v", wordCount: 1, title: `章 ${index}`, sortOrder: index,
  }));
  const collapsed = new Set(["v"]);
  const { result, rerender } = renderHook(({ query }) =>
    useManuscriptDirectory("p", [volume], chapters, selected, query, collapsed), {
    initialProps: { query: "章" },
  });
  act(() => result.current.setPage(2));
  rerender({ query: "" });
  expect(result.current.page).toBe(0);
  expect(result.current.selectedPage).toBeNull();
  expect(result.current.pageGroups).toHaveLength(1);
  expect(result.current.pageGroups[0].rows).toHaveLength(0);
  expect(collapsed.has("v")).toBe(true);
});

it("目录删除导致当前页不存在时，后续新增不会跳回已经离开的旧页", () => {
  const volume = { id:"v", projectId:"p", title:"第一卷", sortOrder:0, createdAt:"t", updatedAt:"t" };
  const chapters = Array.from({ length:401 }, (_, index) => ({
    ...volume, id:`c${index}`, volumeId:"v", wordCount:1, title:`第 ${index+1} 章`, sortOrder:index,
  }));
  const collapsed = new Set<string>();
  const { result, rerender } = renderHook((rows: typeof chapters) =>
    useManuscriptDirectory("p",[volume],rows,"c0","",collapsed), { initialProps: chapters });
  act(() => result.current.setPage(4));
  expect(result.current.page).toBe(4);
  rerender(chapters.slice(0,120));
  expect(result.current.page).toBe(1);
  rerender(chapters);
  expect(result.current.page).toBe(1);
  expect(result.current.pageGroups.flatMap(group => group.rows).some(row => row.id === "c400")).toBe(false);
});
