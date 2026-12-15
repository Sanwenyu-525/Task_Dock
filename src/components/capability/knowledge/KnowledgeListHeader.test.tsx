/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeBase } from "../../../lib/bridge";
import { t } from "../../../i18n";
import KnowledgeListHeader from "./KnowledgeListHeader";
import knowledgeCss from "./knowledge.css?raw";

const base: KnowledgeBase = {
  id: "kb-1",
  name: "全局参考资料",
  description: "项目外已有资料",
  kind: "personal",
  ownership: "global",
  projectId: null,
  workspaceId: null,
  favorite: false,
  docCount: 12,
  indexedCount: 12,
  failedCount: 0,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
};

function renderHeader(searchMode = false) {
  const onBackToNav = vi.fn();
  render(
    <KnowledgeListHeader
      t={t}
      base={base}
      totalLabel="共 12 篇"
      searchMode={searchMode}
      onBackToNav={onBackToNav}
    />,
  );
  return { onBackToNav };
}

afterEach(cleanup);

it("返回入口位于头部同行最左侧，标题与文档统计依次排列", () => {
  renderHeader();
  const head = document.querySelector(".kb-head");
  expect(head).not.toBeNull();
  const back = head!.querySelector(".kb-back");
  expect(back).not.toBeNull();
  // 返回入口是头部第一个子节点，左缘对齐头部 padding。
  expect(head!.firstElementChild).toBe(back);
  expect(back!.classList.contains("btn")).toBe(true);
  expect(back!.classList.contains("xs")).toBe(true);
  expect(screen.getByRole("button", { name: "返回知识库" })).toBe(back);

  const title = head!.querySelector(".cap-ellipsis");
  expect(title).not.toBeNull();
  expect(title!.textContent).toBe(base.name);
  const total = head!.querySelector(".kb-doc-total");
  expect(total).not.toBeNull();
  expect(total!.textContent).toBe("共 12 篇");
});

it("窄栏步骤视图渲染不崩：返回入口、标题、统计仍在同一头部", () => {
  renderHeader();
  const head = document.querySelector(".kb-head");
  expect(head).not.toBeNull();
  expect(head!.querySelector(".kb-back")).not.toBeNull();
  expect(head!.querySelector(".cap-ellipsis")).not.toBeNull();
  expect(head!.querySelector(".kb-doc-total")).not.toBeNull();
});

it("点击返回入口触发回到导航列", () => {
  const { onBackToNav } = renderHeader();
  fireEvent.click(screen.getByRole("button", { name: "返回知识库" }));
  expect(onBackToNav).toHaveBeenCalledTimes(1);
});

it("检索模式下统计态保留在标题右侧", () => {
  renderHeader(true);
  const total = document.querySelector(".kb-head .kb-doc-total");
  expect(total).not.toBeNull();
  expect(total!.classList.contains("is-search")).toBe(true);
});

/** 取某个容器查询块内、下一个 @container 之前的片段文本。 */
function containerBlock(query: string): string {
  const start = knowledgeCss.indexOf(query);
  expect(start, `knowledge.css 缺少容器查询：${query}`).not.toBe(-1);
  const rest = knowledgeCss.slice(start + query.length);
  const next = rest.indexOf("@container");
  return next === -1 ? rest : rest.slice(0, next);
}

describe("knowledge.css 头部同行契约", () => {
  it("返回入口在基础规则里默认可见，不依赖 ≤1020px 容器查询分支", () => {
    // 基础（非容器查询）规则必须把 .kb-back 设为 inline-flex。
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.kb-back\s*\{[^}]*display:\s*inline-flex/,
    );
    // 不存在基础隐藏规则：旧实现的 `.kb-back { display: none }` 不得回归。
    expect(knowledgeCss).not.toMatch(
      /(^|\})\s*\.kb-back\s*\{[^}]*display:\s*none/,
    );
  });

  it("≤1020px 与 ≤760px 容器查询分支都不再用 display 决定 .kb-back 可见性", () => {
    const medium = containerBlock("@container cap-body (max-width: 1020px)");
    const narrow = containerBlock("@container cap-body (max-width: 760px)");
    expect(medium).not.toMatch(/\.kb-back\s*\{[^}]*display:/);
    expect(narrow).not.toMatch(/\.kb-back\s*\{[^}]*display:/);
  });

  it("960–1020 区间列表槽位不再被整体 display:none，列表头返回入口保留为窄轨", () => {
    const medium = containerBlock("@container cap-body (max-width: 1020px)");
    // 旧规则：`.knowledge-section.has-detail .kb-docs-slot { display: none }` 必须被移除。
    expect(medium).not.toMatch(
      /\.knowledge-section\.has-detail\s+\.kb-docs-slot\s*\{[^}]*display:\s*none/,
    );
    // 新规则：导航展开的有文档态保留列表头窄轨，槽位 display:flex。
    expect(medium).toMatch(
      /\.knowledge-section\.has-detail:not\(\.nav-collapsed\):not\(\.without-base\)\s+\.kb-docs-slot\s*\{[^}]*display:\s*flex/,
    );
    // 窄轨内只保留头部，列表体（非 .kb-head 子项）收起。
    expect(medium).toMatch(
      /\.kb-docs-slot\s*>\s*\.kb-docs\s*>\s*:not\(\.kb-head\)\s*\{[^}]*display:\s*none/,
    );
  });

  it("标题区设 min-width 下限（不为 0）+ 单行省略，右侧操作不换行、不收缩", () => {
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.cap-ellipsis\s*\{[^}]*min-width:\s*78px/,
    );
    expect(knowledgeCss).not.toMatch(
      /\.kb-head\s*>\s*\.cap-ellipsis\s*\{[^}]*min-width:\s*0/,
    );
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.cap-ellipsis\s*\{[^}]*text-overflow:\s*ellipsis/,
    );
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.cap-ellipsis\s*\{[^}]*white-space:\s*nowrap/,
    );
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.cap-inline\s*\{[^}]*flex-wrap:\s*nowrap/,
    );
  });

  it("960–1020 三栏预算：窄轨 ≥292px、详情 ≥420px，不压到可读下限以下", () => {
    const medium = containerBlock("@container cap-body (max-width: 1020px)");
    expect(medium).toMatch(
      /grid-template-columns:\s*minmax\(190px,\s*230px\)\s+minmax\(292px,\s*300px\)\s+minmax\(420px,\s*1fr\)/,
    );
  });

  it("列表头统计不参与压缩、不换行；窄栏收紧间距与标题下限防溢出", () => {
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.kb-doc-total\s*\{[^}]*flex:\s*0\s*0\s*auto/,
    );
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*>\s*\.kb-doc-total\s*\{[^}]*white-space:\s*nowrap/,
    );
    const narrow = containerBlock("@container cap-body (max-width: 760px)");
    expect(narrow).toMatch(/\.kb-head\s*\{[^}]*gap:/);
    expect(narrow).toMatch(
      /\.kb-head\s*>\s*\.cap-ellipsis\s*\{[^}]*min-width:\s*52px/,
    );
  });

  it("≤400px 详情头返回入口收成纯图标：文案隐藏、间距归零，可访问名由 aria-label 保留", () => {
    const narrow = containerBlock("@container cap-body (max-width: 400px)");
    expect(narrow).toMatch(/\.kb-detail\s+\.kb-back-label\s*\{[^}]*display:\s*none/);
    expect(narrow).toMatch(/\.kb-detail\s+\.kb-back\s*\{[^}]*gap:\s*0/);
    // 回退检测：窄档不得再把文案节点作为可见内容。
    expect(narrow).not.toMatch(/\.kb-detail\s+\.kb-back-label\s*\{[^}]*display:\s*(inline|inline-flex|flex)/);
  });

  it("头部自带最小高度，保证有无返回入口/右侧操作时头高一致", () => {
    expect(knowledgeCss).toMatch(
      /\.kb-head\s*\{[^}]*min-block-size:\s*var\(--space-8\)/,
    );
  });
});
