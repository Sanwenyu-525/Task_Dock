//! 历史事件条目 · 只读详情视图（原型校准，2026-11-27）。
//!
//! ## 归属
//! 本视图只在「世界观条目 kind=event 且处于只读详情态」时由 WorldviewPanel 渲染；
//! 点「编辑」后仍由 WorldviewPanel 切换表单，本视图不写表单、不二次 invoke 数据。
//!
//! ## 数据诚实口径（硬规则）
//! - 真实可用：`entry.name / description / tags / kind`、`refs`（章节引用：
//!   chapterId / chapterTitle / volumeTitle / note / sortOrder）、`characters`、
//!   `relations`（后两者本地未维护「事件–人物」关联表，本视图不据此派生节点）。
//! - 可核对派生：
//!   - 「章节区间 / 发生时间」= refs 按章节去重后，`sortOrder` 齐全且互不相同才可
//!     取首尾；次序无法判定（缺次序、次序并列）时只列出章节标题，不猜区间。
//!   - 「出场记录」= refs 按章节去重分组后的章节行；章数用 `countRefChapters(refs)`，
//!     同一章多条引用只算一章；refs 为空时不显示「0 章」。
//!   - 「类型徽章」= `entry.kind` 的中文标签。
//! - 本地无字段（事件类型、持续时间、发生地点、当前状态、重要程度星级、核心意点、
//!   事件经过阶段时间线、人物/组织/地点/前后事件关联、正面/负面/长期影响）：
//!   统一「暂未提供」或整块说明，不编造计数、星级、日期区间、图片或链接。

import { CalendarDays } from "lucide-react";
import { RefSection } from "./RefSection";
import { refChapterLabel } from "./chapterLabels";
import { countRefChapters, type SettingDetailProps } from "./settingDetailProps";
import { WORLDVIEW_KIND_LABELS, type NovelEntityRef } from "./types";
import "./eventDetail.css";

/** 按章节去重后的一条出场记录。 */
interface ChapterGroup {
  key: string;
  chapterId: string;
  chapterTitle: string;
  volumeTitle: string;
  note: string;
  sortOrder: number;
}

/** refs 按章节去重分组；组内取最早 `sortOrder` 作为组次序，备注保留第一条非空备注。 */
function groupRefsByChapter(refs: readonly NovelEntityRef[]): ChapterGroup[] {
  const map = new Map<string, ChapterGroup>();
  for (const ref of refs) {
    const key = ref.chapterId || `${ref.volumeTitle}::${ref.chapterTitle}`;
    const existing = map.get(key);
    if (existing) {
      if (!existing.note && ref.note) existing.note = ref.note;
      if (ref.sortOrder < existing.sortOrder) existing.sortOrder = ref.sortOrder;
    } else {
      map.set(key, {
        key,
        chapterId: ref.chapterId,
        chapterTitle: ref.chapterTitle,
        volumeTitle: ref.volumeTitle,
        note: ref.note,
        sortOrder: ref.sortOrder,
      });
    }
  }
  return [...map.values()].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.chapterTitle.localeCompare(b.chapterTitle),
  );
}

/**
 * 章节区间派生文案。
 * - 无引用 → null（视图写「暂未提供」）；
 * - 单章 → 该章标签；
 * - 多章：每条次序都是有限数值且互不相同才可判定首尾，返回 `首章 ~ 末章`；
 *   次序缺失或并列时只列出章节标题，不猜区间。
 */
function chapterRangeLabel(chapters: readonly ChapterGroup[]): string | null {
  if (chapters.length === 0) return null;
  if (chapters.length === 1) return refChapterLabel(chapters[0]);

  const orderable =
    chapters.every((ref) => Number.isFinite(ref.sortOrder)) &&
    new Set(chapters.map((ref) => ref.sortOrder)).size === chapters.length;
  if (!orderable) {
    return chapters.map((ref) => refChapterLabel(ref)).join("、");
  }
  const sorted = [...chapters].sort((a, b) => a.sortOrder - b.sortOrder);
  return `${refChapterLabel(sorted[0])} ~ ${refChapterLabel(sorted[sorted.length - 1])}`;
}

/** 事件影响三类：本地无影响记录字段，三行统一占位。 */
const IMPACT_ROWS = [
  { key: "positive", label: "正面影响" },
  { key: "negative", label: "负面影响" },
  { key: "longterm", label: "长期影响" },
] as const;

export function EventDetailView(props: SettingDetailProps) {
  const { entry, refs, onRefsChange, projectId, archived, onNotice, onEdit } = props;

  const kindLabel = WORLDVIEW_KIND_LABELS[entry.kind] ?? entry.kind;
  const name = entry.name.trim() || "未命名事件";
  const description = entry.description.trim();
  const tags = entry.tags.filter((tag) => tag.trim() !== "");

  const chapterCount = countRefChapters(refs);
  const chapters = groupRefsByChapter(refs);
  const range = chapterRangeLabel(chapters);
  const hasRefs = refs.length > 0;

  return (
    <div className="novel-event-layout">
      <div className="novel-event-main">
        {/* ── 头部：封面占位 + 名称 + 徽章 + 动作 ── */}
        <header className="novel-event-card novel-event-head">
          <span className="novel-event-cover" aria-hidden="true">
            <CalendarDays size={26} />
          </span>
          <div className="novel-event-head-id">
            <div className="novel-event-title-row">
              <strong className="novel-event-title">{name}</strong>
              <span className="novel-chip">{kindLabel}</span>
            </div>
            <div className="novel-event-meta">
              <span className="novel-event-meta-item">
                章节区间：{range ?? <span className="novel-event-placeholder">暂未提供</span>}
              </span>
              <span className="novel-event-meta-item">
                持续时间：<span className="novel-event-placeholder">暂未提供</span>
              </span>
              <span className="novel-event-meta-item">
                重要程度：<span className="novel-event-placeholder">暂未提供</span>
              </span>
            </div>
          </div>
          <div className="novel-event-actions">
            <button
              type="button"
              className="novel-btn-ghost"
              aria-label="编辑事件条目"
              disabled={archived}
              data-tip={archived ? "项目已归档，事件只读" : undefined}
              onClick={() => {
                if (!archived) onEdit();
              }}
            >
              编辑
            </button>
            {archived && <span className="novel-event-placeholder">项目已归档，当前为只读状态</span>}
          </div>
        </header>

        {/* ── 简介段 + 标签 ── */}
        <section className="novel-event-card" aria-label="事件简介">
          {description ? (
            <p className="novel-event-desc">{description}</p>
          ) : (
            <p className="novel-event-placeholder">暂未提供简介</p>
          )}
          <div className="novel-event-tags">
            {tags.length > 0 ? (
              tags.map((tag) => (
                <span key={tag} className="novel-chip novel-chip-sm">
                  {tag}
                </span>
              ))
            ) : (
              <span className="novel-event-placeholder">暂未设置标签</span>
            )}
          </div>
        </section>

        {/* ── 基础信息 dl ── */}
        <section className="novel-event-card" aria-label="基础信息">
          <h3 className="novel-event-card-title">基础信息</h3>
          <dl className="novel-event-fields">
            <div className="novel-event-field">
              <dt>事件名称</dt>
              <dd>{name}</dd>
            </div>
            <div className="novel-event-field">
              <dt>事件类型</dt>
              <dd className="novel-event-placeholder">暂未提供</dd>
            </div>
            <div className="novel-event-field">
              <dt>发生时间</dt>
              <dd>{range ?? <span className="novel-event-placeholder">暂未提供</span>}</dd>
            </div>
            <div className="novel-event-field">
              <dt>持续时间</dt>
              <dd className="novel-event-placeholder">暂未提供</dd>
            </div>
            <div className="novel-event-field">
              <dt>发生地点</dt>
              <dd className="novel-event-placeholder">暂未提供</dd>
            </div>
            <div className="novel-event-field">
              <dt>当前状态</dt>
              <dd className="novel-event-placeholder">暂未提供</dd>
            </div>
            <div className="novel-event-field">
              <dt>重要程度</dt>
              <dd className="novel-event-placeholder">暂未提供</dd>
            </div>
          </dl>
        </section>

        {/* ── 事件概述 + 核心意点 ── */}
        <section className="novel-event-card" aria-label="事件概述">
          <h3 className="novel-event-card-title">事件概述</h3>
          {description ? (
            <p className="novel-event-desc">{description}</p>
          ) : (
            <p className="novel-event-placeholder">暂未提供事件概述</p>
          )}
          <div className="novel-event-subhead">核心意点</div>
          <p className="novel-event-placeholder">暂未提供核心意点（本地未维护该字段）</p>
        </section>

        {/* ── 事件经过时间线：无阶段记录，不渲染 01–04 假阶段 ── */}
        <section className="novel-event-card" aria-label="事件时间线（经过）">
          <h3 className="novel-event-card-title">事件时间线（经过）</h3>
          <div className="novel-event-timeline-box" role="note">
            <span className="novel-event-placeholder">
              暂未提供事件经过阶段；阶段划分与章节对应需在条目详情中记录。
            </span>
          </div>
        </section>
      </div>

      <aside className="novel-event-rail">
        {/* ── 事件关联图：本地未维护事件–人物/组织/地点/事件关联表 ── */}
        <section className="novel-event-card" aria-label="事件关联图">
          <h3 className="novel-event-card-title">事件关联图</h3>
          <p className="novel-event-placeholder">
            暂未提供核心人物、组织、地点、相关人物、后续事件与关联事件；本地未保存事件关联表。
          </p>
        </section>

        {/* ── 事件影响：正面 / 负面 / 长期，均无记录字段 ── */}
        <section className="novel-event-card" aria-label="事件影响">
          <h3 className="novel-event-card-title">事件影响</h3>
          <dl className="novel-event-fields">
            {IMPACT_ROWS.map((row) => (
              <div key={row.key} className="novel-event-field">
                <dt>
                  <span
                    className="novel-event-impact-dot"
                    data-impact={row.key}
                    aria-hidden="true"
                  />
                  {row.label}
                </dt>
                <dd className="novel-event-placeholder">暂未提供</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* ── 出场记录：refs 按章节去重分组 ── */}
        <section className="novel-event-card" aria-label="出场记录">
          <header className="novel-event-card-head">
            <h3 className="novel-event-card-title">出场记录</h3>
            {hasRefs && <span className="novel-count">共 {chapterCount} 章</span>}
          </header>
          {chapters.length > 0 ? (
            <ul className="novel-event-chapter-list">
              {chapters.map((chapter) => (
                <li key={chapter.key} className="novel-event-chapter-row">
                  <span className="novel-event-chapter-title">
                    {refChapterLabel(chapter)}
                  </span>
                  {chapter.note ? (
                    <span className="novel-event-chapter-note">{chapter.note}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="novel-event-placeholder">暂未提供出场记录</p>
          )}
        </section>

        {/* ── 关联章节：共享 RefSection，同时承担新增关联与解绑 ── */}
        <RefSection
          projectId={projectId}
          entityType="worldview"
          entityId={entry.id}
          disabled={archived}
          onNotice={onNotice}
          title="关联章节"
          onRefsChange={onRefsChange}
        />
      </aside>
    </div>
  );
}
