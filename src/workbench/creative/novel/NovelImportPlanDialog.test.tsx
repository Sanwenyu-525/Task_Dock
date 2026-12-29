/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NovelImportPlanDialog } from "./NovelImportPlanDialog";
import type { NovelImportPlan } from "../../../lib/bridge";

afterEach(cleanup);

function skippedPlan(count = 1): NovelImportPlan {
  return {
    planId: "skip-plan", planHash: "hash", projectId: "project", mode: "chapter_files", targetVolumeId: null,
    createdAt: "2026-12-08T00:00:00Z", expiresAt: "2099-12-08T00:10:00Z", files: [],
    summary: { total: count, create: 0, update: 0, link: 0, skip: count, conflict: 0 },
    items: Array.from({ length: count }, (_, index) => ({
      key: `item-${index}`, fileId: `file-${index}`, relativePath: `副本/第${index + 1}章.txt`,
      sectionKey: "whole-file", title: `第${index + 1}章`, ordinal: index, action: "skip",
      matchKind: "duplicate_content", chapterId: `chapter-${index}`, chapterTitle: `第${index + 1}章`,
      sourceHash: "same", localHash: "same", baseSourceHash: null, baseLocalHash: null,
      charCount: 100, reason: "内容与已有章节相同，跳过重复导入",
    })),
  };
}

it("仅有双变冲突时提供明确的登记操作", () => {
  const plan: NovelImportPlan = {
    planId: "plan", planHash: "hash", projectId: "project", mode: "new_chapters", targetVolumeId: null,
    createdAt: "2026-12-06T00:00:00Z", expiresAt: "2099-12-06T00:10:00Z", files: [], items: [],
    summary: { total: 2, create: 0, update: 0, link: 0, skip: 0, conflict: 2 },
  };
  const apply = vi.fn();
  render(<NovelImportPlanDialog plan={plan} busy={false} error={null} onClose={vi.fn()} onApply={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "登记冲突（2）" }));
  expect(apply).toHaveBeenCalledTimes(1);
});

it("整批跳过时能看清同标题旧章，并在不应用计划的情况下结束", () => {
  const onClose = vi.fn();
  const onApply = vi.fn();
  render(<NovelImportPlanDialog plan={skippedPlan()} busy={false} error={null} onClose={onClose} onApply={onApply} />);

  expect(screen.getByText("已有章节「第1章」")).toBeTruthy();
  expect(screen.getByText("内容与已有章节相同，跳过重复导入")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("尚未写入正文或来源关联");
  expect(screen.queryByRole("button", { name: /开始导入/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "完成预览" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onApply).not.toHaveBeenCalled();
});

it("同名异文保留跳过原因，只有双方都修改过的项目显示冲突", () => {
  const plan = skippedPlan(2);
  plan.summary = { total: 2, create: 0, update: 0, link: 0, skip: 1, conflict: 1 };
  plan.items[0] = { ...plan.items[0], matchKind: "existing_diff", reason: "同名章节内容不同，不自动覆盖" };
  plan.items[1] = { ...plan.items[1], action: "conflict", matchKind: "both_changed", reason: "源与章节都已被修改，需人工决定保留哪边" };
  render(<NovelImportPlanDialog plan={plan} busy={false} error={null} onClose={vi.fn()} onApply={vi.fn()} />);

  const items = within(screen.getByRole("list", { name: "逐项导入计划" })).getAllByRole("listitem");
  expect(within(items[0]).getByText("跳过")).toBeTruthy();
  expect(within(items[0]).getByText("同名章节内容不同，不自动覆盖")).toBeTruthy();
  expect(within(items[1]).getByText("冲突")).toBeTruthy();
  expect(screen.getByRole("button", { name: "登记冲突（1）" })).toBeTruthy();
});

it("超过 200 项仍可逐页检查跳过原因，新计划从第一页开始", () => {
  const plan = skippedPlan(201);
  plan.items[200] = { ...plan.items[200], chapterId: null, chapterTitle: "第1章", matchKind: "duplicate_source_content", reason: "同批内容与第1章相同，保留首次导入项" };
  const props = { busy: false, error: null, onClose: vi.fn(), onApply: vi.fn() };
  const view = render(<NovelImportPlanDialog plan={plan} {...props} />);

  const items = () => within(screen.getByRole("list", { name: "逐项导入计划" })).getAllByRole("listitem");
  expect(items()).toHaveLength(200);
  expect(screen.queryByText("同批内容与第1章相同，保留首次导入项")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(items()).toHaveLength(1);
  expect(screen.getByText("本批保留「第1章」")).toBeTruthy();
  expect(screen.getByText("同批内容与第1章相同，保留首次导入项")).toBeTruthy();
  expect((screen.getByRole("button", { name: "下一页" }) as HTMLButtonElement).disabled).toBe(true);

  view.rerender(<NovelImportPlanDialog plan={{ ...plan, planId: "new-plan" }} {...props} />);
  expect(items()).toHaveLength(200);
  expect((screen.getByRole("button", { name: "上一页" }) as HTMLButtonElement).disabled).toBe(true);
});

it.each(["expired","apply-failed"] as const)("保留 %s 计划明细供核对，但不重复应用旧计划", reason => {
  const plan=skippedPlan();
  plan.summary={total:1,create:1,update:0,link:0,skip:0,conflict:0};
  plan.items[0]={...plan.items[0],action:"create"};
  if(reason==="expired") plan.expiresAt="2000-01-01T00:00:00Z";
  const apply=vi.fn(), close=vi.fn();
  render(<NovelImportPlanDialog plan={plan} busy={false} error={reason==="apply-failed"?"未确认导入结果，请重新预览。":null} onClose={close} onApply={apply}/>);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(within(screen.getByRole("list",{name:"逐项导入计划"})).getAllByRole("listitem")).toHaveLength(1);
  expect(screen.queryByRole("button",{name:/开始导入/})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"返回重新预览"}));
  expect(close).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
});

it("提交未知时显示核对原操作，即使预览已过期也由后端先查已提交回执",()=>{
  const plan=skippedPlan();
  plan.summary={total:1,create:1,update:0,link:0,skip:0,conflict:0};
  plan.items[0]={...plan.items[0],action:"create"};
  plan.expiresAt="2000-01-01T00:00:00Z";
  const apply=vi.fn(),close=vi.fn();
  render(<NovelImportPlanDialog plan={plan} busy={false} error="提交结果尚未确认" outcomeUnknown onClose={close} onApply={apply}/>);
  expect(screen.getByText(/若已提交读取原回执/)).toBeTruthy();
  expect(screen.queryByRole("button",{name:/开始导入|返回重新预览/})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"核对／重试原操作"}));
  expect(apply).toHaveBeenCalledExactlyOnceWith();
  expect(close).not.toHaveBeenCalled();
});
