//! 物品/道具条目 · 只读详情视图（原型校准，2026-11-27；2026-11-29 复用共享骨架）。
//!
//! ## 归属
//! 本视图只在「世界观条目 kind=item 且处于只读详情态」时由 WorldviewPanel 渲染；
//! 点「编辑」后仍由 WorldviewPanel 切换表单，本视图不写表单、不二次 invoke 数据。
//!
//! ## 数据诚实口径（硬规则）
//! - 真实可用：`entry.name / description / tags / kind`、`refs`（章节引用）。
//!   `entries` 为当前 kind 的已加载窗口（非同类全量），本视图不消费；人物关系本轮不加载。
//! - 可核对派生：
//!   - 「首次出现」= `firstRef(refs)`（全书序：卷序 → 章序 → 创建时间 → id；
//!     顺序不可判定时返回 null，写「暂未提供」，不猜章节）。
//!   - 「出场记录」= `orderedChapterList(refs)` 的章节行；章数用 `countRefChapters(refs)`，
//!     同一章多条引用只算一章；refs 为空时不显示「0 章」。
//!   - 「类型」= `entry.kind` 的中文标签。
//! - 本地无字段（别名、来历、归属、当前状态、重要程度星级、持有与流转、状态变化时间轴、
//!   核心意义、外观图集、相关人物/事件/地点/规则计数）：统一「暂未提供」或整块说明，
//!   不编造数字、星级、日期、图片或链接。

import { Package } from "lucide-react";
import { RefSection } from "./RefSection";
import { refChapterLabel } from "./chapterLabels";
import {
  countRefChapters,
  firstRef,
  orderedChapterList,
  type SettingDetailProps,
} from "./settingDetailProps";
import { WORLDVIEW_KIND_LABELS } from "./types";
import {
  EntityChapterList,
  EntityDetailCard,
  EntityDetailHeader,
  EntityDetailLayout,
  EntityField,
  EntityFieldList,
  EntityMetaItem,
} from "./EntityDetailLayout";

/** 关联设定计数格：本地未维护条目间关联字段，四类全部占位。 */
const RELATED_CELLS = ["相关人物", "相关事件", "相关地点", "相关规则/能力"] as const;

export function ItemDetailView(props: SettingDetailProps) {
  const { entry, refs, onRefsChange, projectId, archived, onNotice, onEdit } = props;

  const kindLabel = WORLDVIEW_KIND_LABELS[entry.kind] ?? entry.kind;
  const name = entry.name.trim() || "未命名物品";
  const description = entry.description.trim();
  const tags = entry.tags.filter((tag) => tag.trim() !== "");

  const chapterCount = countRefChapters(refs);
  const chapters = orderedChapterList(refs);
  const first = firstRef(refs);
  const hasRefs = refs.length > 0;

  return (
    <EntityDetailLayout
      main={
        <>
          <EntityDetailHeader
            kind={entry.kind}
            icon={<Package size={26} />}
            name={name}
            kindLabel={kindLabel}
            archived={archived}
            editLabel="编辑物品条目"
            onEdit={onEdit}
            meta={
              <>
                <EntityMetaItem>类型：{kindLabel}</EntityMetaItem>
                <EntityMetaItem>
                  重要程度：
                  <span className="novel-entity-placeholder">暂未提供</span>
                </EntityMetaItem>
                <EntityMetaItem>
                  章节引用：
                  {hasRefs ? (
                    `关联 ${chapterCount} 章`
                  ) : (
                    <span className="novel-entity-placeholder">暂未提供</span>
                  )}
                </EntityMetaItem>
              </>
            }
          />

          {/* ── 简介段 + 标签：描述只在这里出现一次 ── */}
          <EntityDetailCard title="物品简介" ariaLabel="物品简介">
            {description ? (
              <p className="novel-entity-desc">{description}</p>
            ) : (
              <p className="novel-entity-placeholder">暂未提供简介</p>
            )}
            <div className="novel-entity-tags">
              {tags.length > 0 ? (
                tags.map((tag) => (
                  <span key={tag} className="novel-chip novel-chip-sm">
                    {tag}
                  </span>
                ))
              ) : (
                <span className="novel-entity-placeholder">暂未设置标签</span>
              )}
            </div>
          </EntityDetailCard>

          {/* ── 基础信息：真实字段 + 类型专属的来历 / 归属占位 ── */}
          <EntityDetailCard title="基础信息" ariaLabel="基础信息">
            <EntityFieldList>
              <EntityField label="正式名称">{name}</EntityField>
              <EntityField label="别名" placeholder />
              <EntityField label="类型">{kindLabel}</EntityField>
              <EntityField label="来历" placeholder />
              <EntityField label="归属" placeholder />
              <EntityField label="首次出现" placeholder={!first}>
                {first ? refChapterLabel(first) : "暂未提供"}
              </EntityField>
              <EntityField label="当前状态" placeholder />
              <EntityField label="重要程度" placeholder />
            </EntityFieldList>
          </EntityDetailCard>

          {/* ── 核心意义：本地无字段 ── */}
          <EntityDetailCard title="核心意义" ariaLabel="核心意义">
            <p className="novel-entity-placeholder">暂未提供核心意义（本地未维护该字段）</p>
          </EntityDetailCard>

          {/* ── 外观与细节：无图片资源，不放假色块 ── */}
          <EntityDetailCard title="外观与细节" ariaLabel="外观与细节">
            <div className="novel-entity-placeholder-box" role="note">
              <span className="novel-entity-placeholder">暂未提供图集（本地无图片资源）</span>
            </div>
          </EntityDetailCard>

          {/* ── 关联设定：条目间关联尚未接入 ── */}
          <EntityDetailCard title="关联设定" ariaLabel="关联设定">
            <div className="novel-entity-relation-grid">
              {RELATED_CELLS.map((label) => (
                <div key={label} className="novel-entity-relation-cell">
                  <span className="novel-entity-relation-label">{label}</span>
                  <span className="novel-entity-placeholder">暂未提供</span>
                </div>
              ))}
            </div>
            <p className="novel-entity-placeholder">
              条目之间的关联关系尚未接入，暂不展示计数与条目。
            </p>
          </EntityDetailCard>
        </>
      }
      rail={
        <>
          {/* ── 持有与流转：无持有者时间线字段 ── */}
          <EntityDetailCard title="持有与流转" ariaLabel="持有与流转">
            <p className="novel-entity-placeholder">
              暂未提供（本地暂无持有者与流转时间线记录）
            </p>
          </EntityDetailCard>

          {/* ── 状态变化：无状态字段 ── */}
          <EntityDetailCard title="状态变化" ariaLabel="状态变化">
            <p className="novel-entity-placeholder">暂未提供（本地暂无状态变更记录）</p>
          </EntityDetailCard>

          {/* ── 出场记录：refs 按章节去重分组 ── */}
          <EntityDetailCard
            title="出场记录"
            ariaLabel="出场记录"
            hint={hasRefs ? `共 ${chapterCount} 章` : undefined}
          >
            {chapters.length > 0 ? (
              <EntityChapterList chapters={chapters} />
            ) : (
              <p className="novel-entity-placeholder">暂未提供出场记录</p>
            )}
          </EntityDetailCard>

          {/* ── 关联章节：共享 RefSection，同时承担新增关联与解绑 ── */}
          <RefSection
            projectId={projectId}
            entityType="worldview"
            entityId={entry.id}
            disabled={archived}
            onNotice={onNotice}
            title="关联章节"
            onRefsChange={onRefsChange} onOpenChapter={props.onOpenChapter}
          />
        </>
      }
    />
  );
}
