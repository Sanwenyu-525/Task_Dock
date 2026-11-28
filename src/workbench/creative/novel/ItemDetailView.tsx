//! 物品/道具条目 · 只读详情视图（原型校准，2026-11-27）。
//!
//! ## 归属
//! 本视图只在「世界观条目 kind=item 且处于只读详情态」时由 WorldviewPanel 渲染；
//! 点「编辑」后仍由 WorldviewPanel 切换表单，本视图不写表单、不二次 invoke 数据。
//!
//! ## 数据诚实口径（硬规则）
//! - 真实可用：`entry.name / description / tags / kind`、`refs`（章节引用）。
//! - 可核对派生：
//!   - 「首次出现」= refs 中按 `sortOrder`（次序相同再按章标题）最早的一条；
//!     refs 为空时写「暂未提供」，不猜章节。
//!   - 「出场记录」= refs 按章节去重分组后的章节行；章数用 `countRefChapters(refs)`，
//!     同一章多条引用只算一章；refs 为空时不显示「0 章」。
//!   - 「类型」= `entry.kind` 的中文标签。
//! - 本地无字段（别名、当前状态、重要程度星级、持有与流转、状态变化时间轴、核心意义、
//!   外观图集、相关人物/事件/地点/规则计数）：统一「暂未提供」或整块说明，不编造
//!   数字、星级、日期、图片或链接。

import { Package } from "lucide-react";
import { RefSection } from "./RefSection";
import { refChapterLabel } from "./chapterLabels";
import { countRefChapters, type SettingDetailProps } from "./settingDetailProps";
import { WORLDVIEW_KIND_LABELS, type NovelEntityRef } from "./types";
import "./itemDetail.css";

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

/** refs 中次序最早的一条；无可判定顺序时返回 null（视图写「暂未提供」）。 */
function firstRef(refs: readonly NovelEntityRef[]): NovelEntityRef | null {
  if (refs.length === 0) return null;
  return [...refs].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.chapterTitle.localeCompare(b.chapterTitle),
  )[0];
}

/** 关联设定计数格：本地未维护条目间关联字段，四类全部占位。 */
const RELATED_CELLS = ["相关人物", "相关事件", "相关地点", "相关规则/能力"] as const;

export function ItemDetailView(props: SettingDetailProps) {
  const { entry, refs, onRefsChange, projectId, archived, onNotice, onEdit } = props;

  const kindLabel = WORLDVIEW_KIND_LABELS[entry.kind] ?? entry.kind;
  const name = entry.name.trim() || "未命名物品";
  const description = entry.description.trim();
  const tags = entry.tags.filter((tag) => tag.trim() !== "");

  const chapterCount = countRefChapters(refs);
  const chapters = groupRefsByChapter(refs);
  const first = firstRef(refs);
  const hasRefs = refs.length > 0;

  return (
    <div className="novel-item-layout">
      <div className="novel-item-main">
        {/* ── 头部：封面占位 + 名称 + 徽章 + 动作 ── */}
        <header className="novel-item-card novel-item-head">
          <span className="novel-item-cover" aria-hidden="true">
            <Package size={26} />
          </span>
          <div className="novel-item-head-id">
            <div className="novel-item-title-row">
              <strong className="novel-item-title">{name}</strong>
              <span className="novel-chip">{kindLabel}</span>
            </div>
            <div className="novel-item-meta">
              <span className="novel-item-meta-item">
                类型：{kindLabel}
              </span>
              <span className="novel-item-meta-item">
                重要程度：<span className="novel-item-placeholder">暂未提供</span>
              </span>
              <span className="novel-item-meta-item">
                章节引用：
                {hasRefs ? `关联 ${chapterCount} 章` : <span className="novel-item-placeholder">暂未提供</span>}
              </span>
            </div>
          </div>
          <div className="novel-item-actions">
            <button
              type="button"
              className="novel-btn-ghost"
              aria-label="编辑物品条目"
              disabled={archived}
              onClick={() => {
                if (!archived) onEdit();
              }}
            >
              编辑
            </button>
            {archived && <span className="novel-item-placeholder">项目已归档，当前为只读状态</span>}
          </div>
        </header>

        {/* ── 简介段 + 标签 ── */}
        <section className="novel-item-card" aria-label="物品简介">
          {description ? (
            <p className="novel-item-desc">{description}</p>
          ) : (
            <p className="novel-item-placeholder">暂未提供简介</p>
          )}
          <div className="novel-item-tags">
            {tags.length > 0 ? (
              tags.map((tag) => (
                <span key={tag} className="novel-chip novel-chip-sm">
                  {tag}
                </span>
              ))
            ) : (
              <span className="novel-item-placeholder">暂未设置标签</span>
            )}
          </div>
        </section>

        {/* ── 基础信息 dl ── */}
        <section className="novel-item-card" aria-label="基础信息">
          <h3 className="novel-item-card-title">基础信息</h3>
          <dl className="novel-item-fields">
            <div className="novel-item-field">
              <dt>正式名称</dt>
              <dd>{name}</dd>
            </div>
            <div className="novel-item-field">
              <dt>别名</dt>
              <dd className="novel-item-placeholder">暂未提供</dd>
            </div>
            <div className="novel-item-field">
              <dt>类型</dt>
              <dd>{kindLabel}</dd>
            </div>
            <div className="novel-item-field">
              <dt>首次出现</dt>
              <dd className={first ? undefined : "novel-item-placeholder"}>
                {first ? refChapterLabel(first) : "暂未提供"}
              </dd>
            </div>
            <div className="novel-item-field">
              <dt>当前状态</dt>
              <dd className="novel-item-placeholder">暂未提供</dd>
            </div>
            <div className="novel-item-field">
              <dt>重要程度</dt>
              <dd className="novel-item-placeholder">暂未提供</dd>
            </div>
          </dl>
        </section>

        {/* ── 物品描述 ── */}
        <section className="novel-item-card" aria-label="物品描述">
          <h3 className="novel-item-card-title">物品描述</h3>
          {description ? (
            <p className="novel-item-desc">{description}</p>
          ) : (
            <p className="novel-item-placeholder">暂未提供描述</p>
          )}
        </section>

        {/* ── 核心意义：本地无字段 ── */}
        <section className="novel-item-card" aria-label="核心意义">
          <h3 className="novel-item-card-title">核心意义</h3>
          <p className="novel-item-placeholder">暂未提供核心意义（本地未维护该字段）</p>
        </section>

        {/* ── 外观与细节：无图片资源，不放假色块 ── */}
        <section className="novel-item-card" aria-label="外观与细节">
          <h3 className="novel-item-card-title">外观与细节</h3>
          <div className="novel-item-placeholder-box" role="note">
            <span className="novel-item-placeholder">暂未提供图集（本地无图片资源）</span>
          </div>
        </section>

        {/* ── 关联设定：条目间关联尚未接入 ── */}
        <section className="novel-item-card" aria-label="关联设定">
          <h3 className="novel-item-card-title">关联设定</h3>
          <div className="novel-item-relation-grid">
            {RELATED_CELLS.map((label) => (
              <div key={label} className="novel-item-relation-cell">
                <span className="novel-item-relation-label">{label}</span>
                <span className="novel-item-placeholder">暂未提供</span>
              </div>
            ))}
          </div>
          <p className="novel-item-placeholder">条目之间的关联关系尚未接入，暂不展示计数与条目。</p>
        </section>
      </div>

      <aside className="novel-item-rail">
        {/* ── 持有与流转：无持有者时间线字段 ── */}
        <section className="novel-item-card" aria-label="持有与流转">
          <h3 className="novel-item-card-title">持有与流转</h3>
          <p className="novel-item-placeholder">暂未提供（本地暂无持有者与流转时间线记录）</p>
        </section>

        {/* ── 状态变化：无状态字段 ── */}
        <section className="novel-item-card" aria-label="状态变化">
          <h3 className="novel-item-card-title">状态变化</h3>
          <p className="novel-item-placeholder">暂未提供（本地暂无状态变更记录）</p>
        </section>

        {/* ── 出场记录：refs 按章节去重分组 ── */}
        <section className="novel-item-card" aria-label="出场记录">
          <header className="novel-item-card-head">
            <h3 className="novel-item-card-title">出场记录</h3>
            {hasRefs && <span className="novel-count">共 {chapterCount} 章</span>}
          </header>
          {chapters.length > 0 ? (
            <ul className="novel-item-chapter-list">
              {chapters.map((chapter) => (
                <li key={chapter.key} className="novel-item-chapter-row">
                  <span className="novel-item-chapter-title">{refChapterLabel(chapter)}</span>
                  {chapter.note ? (
                    <span className="novel-item-chapter-note">{chapter.note}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="novel-item-placeholder">暂未提供出场记录</p>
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
