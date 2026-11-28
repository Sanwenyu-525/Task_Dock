//! 规则/能力条目 · 只读详情视图（原型校准，2026-11-27）。
//!
//! ## 归属
//! 本视图只在「世界观条目 kind=ability 且处于只读详情态」时由 WorldviewPanel 渲染；
//! 点「编辑」后仍由 WorldviewPanel 切换表单，本视图不写表单、不二次 invoke 数据。
//!
//! ## 数据诚实口径（硬规则）
//! - 真实可用：`entry.name / description / tags / kind`、`refs`（章节引用）、
//!   `entries`（同项目六类条目，仅用于同类罗列）。
//! - 可核对派生：
//!   - 「首次出现」= refs 中按 `sortOrder`（次序相同再按章标题）最早的一条；
//!     refs 为空时写「暂未提供」，不猜章节。
//!   - 「出场/应用记录」= refs 按章节去重分组后的章节行；章数用 `countRefChapters(refs)`，
//!     同一章多条引用只算一章；refs 为空时不显示「0 章」。
//!   - 「同类条目」= entries 中 `kind=ability` 且 `id≠entry.id` 的条目名列表；
//!     仅名称罗列，不据此推断体系层级关系。
//! - 本地无字段（体系类型、所属领域、适用范围、当前阶段、能力等级/成长阶段、体系结构
//!   父子关系、核心特征、限制与代价、关联人物/规则/组织/事件计数、重要程度星级、图集）：
//!   统一「暂未提供」或整块说明，不编造数字、星级、Lv 分级、日期、图片或链接。
//! - `charactersLoaded=false / relationsLoaded=false` 表示读取失败或未加载：
//!   降级显示「暂未提供」，不显示「0 人 / 0 条」。

import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  Shield,
  Sparkles,
  Users,
} from "lucide-react";
import { RefSection } from "./RefSection";
import { refChapterLabel } from "./chapterLabels";
import { countRefChapters, type SettingDetailProps } from "./settingDetailProps";
import { WORLDVIEW_KIND_LABELS, type NovelEntityRef } from "./types";
import "./abilityDetail.css";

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

/** 关联关系四格：本地未维护条目间关联字段，四类全部占位；人物格额外标注档案加载状态。 */
const RELATED_CELLS = [
  { key: "character", label: "关联人物", icon: Users, personScoped: true },
  { key: "rule", label: "关联规则", icon: BookOpen, personScoped: false },
  { key: "faction", label: "关联组织", icon: Shield, personScoped: false },
  { key: "event", label: "关联事件", icon: CalendarDays, personScoped: false },
] as const;

export function AbilityDetailView(props: SettingDetailProps) {
  const { entry, entries, refs, charactersLoaded, onRefsChange, projectId, archived, onNotice, onEdit } =
    props;

  const kindLabel = WORLDVIEW_KIND_LABELS[entry.kind] ?? entry.kind;
  const name = entry.name.trim() || "未命名能力";
  const description = entry.description.trim();
  const tags = entry.tags.filter((tag) => tag.trim() !== "");

  const chapterCount = countRefChapters(refs);
  const chapters = groupRefsByChapter(refs);
  const first = firstRef(refs);
  const hasRefs = refs.length > 0;

  // 同类条目：只罗列同名类条目，不推断体系结构；排除自身。
  const siblings = entries
    .filter((item) => item.kind === "ability" && item.id !== entry.id)
    .map((item) => item.name.trim())
    .filter((itemName) => itemName !== "");

  return (
    <div className="novel-ability-layout">
      <div className="novel-ability-main">
        {/* ── 头部：封面占位 + 名称 + 徽章 + 动作 ── */}
        <header className="novel-ability-card novel-ability-head">
          <span className="novel-ability-cover" aria-hidden="true">
            <Sparkles size={26} />
          </span>
          <div className="novel-ability-head-id">
            <div className="novel-ability-title-row">
              <strong className="novel-ability-title">{name}</strong>
              <span className="novel-chip">{kindLabel}</span>
            </div>
            <div className="novel-ability-meta">
              <span className="novel-ability-meta-item">类型：{kindLabel}</span>
              <span className="novel-ability-meta-item">
                重要程度：<span className="novel-ability-placeholder">暂未提供</span>
              </span>
              <span className="novel-ability-meta-item">
                章节引用：
                {hasRefs ? (
                  `关联 ${chapterCount} 章`
                ) : (
                  <span className="novel-ability-placeholder">暂未提供</span>
                )}
              </span>
            </div>
          </div>
          <div className="novel-ability-actions">
            <button
              type="button"
              className="novel-btn-ghost"
              aria-label="编辑规则/能力条目"
              disabled={archived}
              onClick={() => {
                if (!archived) onEdit();
              }}
            >
              编辑
            </button>
            {archived && (
              <span className="novel-ability-placeholder">项目已归档，当前为只读状态</span>
            )}
          </div>
        </header>

        {/* ── 简介段 + 标签 ── */}
        <section className="novel-ability-card" aria-label="条目简介">
          {description ? (
            <p className="novel-ability-desc">{description}</p>
          ) : (
            <p className="novel-ability-placeholder">暂未提供简介</p>
          )}
          <div className="novel-ability-tags">
            {tags.length > 0 ? (
              tags.map((tag) => (
                <span key={tag} className="novel-chip novel-chip-sm">
                  {tag}
                </span>
              ))
            ) : (
              <span className="novel-ability-placeholder">暂未设置标签</span>
            )}
          </div>
        </section>

        {/* ── 基础信息 dl ── */}
        <section className="novel-ability-card" aria-label="基础信息">
          <h3 className="novel-ability-card-title">基础信息</h3>
          <dl className="novel-ability-fields">
            <div className="novel-ability-field">
              <dt>正式名称</dt>
              <dd>{name}</dd>
            </div>
            <div className="novel-ability-field">
              <dt>体系类型</dt>
              <dd className="novel-ability-placeholder">暂未提供</dd>
            </div>
            <div className="novel-ability-field">
              <dt>所属领域</dt>
              <dd className="novel-ability-placeholder">暂未提供</dd>
            </div>
            <div className="novel-ability-field">
              <dt>适用范围</dt>
              <dd className="novel-ability-placeholder">暂未提供</dd>
            </div>
            <div className="novel-ability-field">
              <dt>首次出现</dt>
              <dd className={first ? undefined : "novel-ability-placeholder"}>
                {first ? refChapterLabel(first) : "暂未提供"}
              </dd>
            </div>
            <div className="novel-ability-field">
              <dt>当前阶段</dt>
              <dd className="novel-ability-placeholder">暂未提供</dd>
            </div>
          </dl>
        </section>

        {/* ── 体系描述 + 核心特征 ── */}
        <section className="novel-ability-card" aria-label="体系描述">
          <h3 className="novel-ability-card-title">体系描述</h3>
          {description ? (
            <p className="novel-ability-desc">{description}</p>
          ) : (
            <p className="novel-ability-placeholder">暂未提供描述</p>
          )}
          <div className="novel-ability-features">
            <span className="novel-ability-features-label">核心特征</span>
            <span className="novel-ability-placeholder">暂未提供</span>
          </div>
        </section>

        {/* ── 体系结构：本地未维护父子层级 ── */}
        <section className="novel-ability-card" aria-label="体系结构">
          <h3 className="novel-ability-card-title">体系结构</h3>
          <div className="novel-ability-placeholder-box" role="note">
            <span className="novel-ability-placeholder">
              暂未提供体系结构（本地未维护父节点与子能力的层级关系）
            </span>
          </div>
        </section>

        {/* ── 能力等级：本地无等级/进度字段，不展示 Lv 分级 ── */}
        <section className="novel-ability-card" aria-label="能力等级（成长阶段）">
          <h3 className="novel-ability-card-title">能力等级（成长阶段）</h3>
          <p className="novel-ability-placeholder">
            暂未提供成长阶段（本地无等级与进度字段，不展示 Lv 分级与达成状态）
          </p>
        </section>

        {/* ── 同类条目：仅名称罗列，不建立体系结构 ── */}
        <section className="novel-ability-card" aria-label="同类条目">
          <header className="novel-ability-card-head">
            <h3 className="novel-ability-card-title">同类条目</h3>
            <span className="novel-ability-placeholder">仅同类罗列，未建立体系结构</span>
          </header>
          {siblings.length > 0 ? (
            <ul className="novel-ability-sibling-list">
              {siblings.map((sibling) => (
                <li key={sibling} className="novel-ability-sibling-item">
                  {sibling}
                </li>
              ))}
            </ul>
          ) : (
            <p className="novel-ability-placeholder">暂未提供同类条目</p>
          )}
        </section>
      </div>

      <aside className="novel-ability-rail">
        {/* ── 关联关系：条目间关联尚未接入，四格全部占位 ── */}
        <section className="novel-ability-card" aria-label="关联关系">
          <h3 className="novel-ability-card-title">关联关系</h3>
          <div className="novel-ability-relation-grid">
            {RELATED_CELLS.map((cell) => (
              <div key={cell.key} className="novel-ability-relation-cell">
                <span className="novel-ability-relation-label">
                  <cell.icon size={13} aria-hidden="true" />
                  {cell.label}
                </span>
                <span className="novel-ability-placeholder">
                  {cell.personScoped && !charactersLoaded
                    ? "暂未提供（人物档案未加载）"
                    : "暂未提供"}
                </span>
              </div>
            ))}
          </div>
          <p className="novel-ability-placeholder">条目之间的关联关系尚未接入，暂不展示计数与条目。</p>
        </section>

        {/* ── 限制与代价：无字段 ── */}
        <section className="novel-ability-card" aria-label="限制与代价">
          <h3 className="novel-ability-card-title">
            <AlertTriangle size={13} aria-hidden="true" />
            限制与代价
          </h3>
          <p className="novel-ability-placeholder">暂未提供限制与代价记录</p>
        </section>

        {/* ── 出场与应用记录：refs 按章节去重分组 ── */}
        <section className="novel-ability-card" aria-label="出场与应用记录">
          <header className="novel-ability-card-head">
            <h3 className="novel-ability-card-title">出场与应用记录</h3>
            {hasRefs && <span className="novel-count">共 {chapterCount} 章</span>}
          </header>
          {chapters.length > 0 ? (
            <ul className="novel-ability-chapter-list">
              {chapters.map((chapter) => (
                <li key={chapter.key} className="novel-ability-chapter-row">
                  <span className="novel-ability-chapter-title">{refChapterLabel(chapter)}</span>
                  {chapter.note ? (
                    <span className="novel-ability-chapter-note">{chapter.note}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="novel-ability-placeholder">暂未提供出场与应用记录</p>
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
