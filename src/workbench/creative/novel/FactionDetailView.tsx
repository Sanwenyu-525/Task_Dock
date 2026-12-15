//! 势力/组织详情只读视图（kind=faction；2026-11-29 复用共享骨架）。
//!
//! 由 WorldviewPanel 在「世界观条目 kind=faction 且未进入编辑表单」时分派；
//! 点编辑交回 WorldviewPanel 切表单，本视图不写表单、不二次反查同一份数据。
//!
//! ## 数据诚实口径（与 settingDetailProps.ts 一致，禁止放宽）
//! - 真实字段：entry.name / description / tags / kind；refs（章节引用）；
//!   characters（面板已按本势力精确过滤的成员快照）。`entries` 为同类条目已加载窗口，
//!   本视图不消费；人物关系本轮不加载，视图不得据此显示「0 条关系」。
//! - 成员按稳定 factionEntryId 关联；旧版缺字段仅在已加载范围内降级文字匹配；
//!   关联章节数 = countRefChapters(refs)。
//! - 本地无字段（简称、所属机构、成立时间、重要性、当前状态、组织目标、核心特征、
//!   近期动态、势力间关系图、相关地点/事件/规则/物品、组织架构、头像图片）一律
//!   「暂未提供」，不编造计数、星级、日期、关系节点、图集或跳转链接。

import {
  BookOpen,
  CalendarDays,
  MapPin,
  Package,
  Shield,
  Sparkles,
  Users,
} from "lucide-react";
import { RefSection } from "./RefSection";
import { WORLDVIEW_KIND_LABELS, type NovelCharacter } from "./types";
import {
  countRefChapters,
  deriveFactionMembers,
  type SettingDetailProps,
} from "./settingDetailProps";
import {
  EntityDetailCard,
  EntityDetailHeader,
  EntityDetailLayout,
  EntityField,
  EntityFieldList,
  EntityMetaItem,
} from "./EntityDetailLayout";
import "./factionDetail.css";

export function FactionDetailView(props: SettingDetailProps) {
  const {
    entry,
    characters,
    charactersLoaded,
    charactersTotal,
    charactersTruncated,
    refs,
    projectId,
    archived,
    onNotice,
    onRefsChange,
    onEdit,
  } = props;

  // 成员派生：人物档案未加载/读取失败时 derived=false，成员区必须降级为「暂未提供」。
  const { members, derived, legacy } = deriveFactionMembers(entry, characters, charactersLoaded);
  const chapterCount = countRefChapters(refs);
  const description = entry.description.trim();
  const tags = entry.tags.filter((tag) => tag.trim() !== "");
  const kindLabel = WORLDVIEW_KIND_LABELS[entry.kind];
  const displayName = entry.name.trim() || "未命名势力";

  /**
   * 成员计数口径：
   * - `charactersTotal` 是后端过滤后全量；缺失时降级为已加载条数并标注「已加载」；
   * - `charactersTruncated === true` 表示还有未加载成员，必须写成「已加载 N / 共 M」，
   *   不得把当前页条数当全部；
   * - 未加载（derived=false）返回 null，由调用方写「暂未提供」，不显示 0 人。
   */
  function memberCountText(): string | null {
    if (!derived) return null;
    const loaded = members.length;
    if (legacy) return `已加载范围内 ${loaded} 人（旧版文字匹配，未确认关联）`;
    if (charactersTruncated === true) {
      return typeof charactersTotal === "number"
        ? `已加载 ${loaded} / 共 ${charactersTotal} 人（还有未加载成员）`
        : `已加载 ${loaded} 人（还有未加载成员，总数未提供）`;
    }
    if (typeof charactersTotal === "number" && charactersTotal !== loaded) {
      return `${charactersTotal} 人（已加载 ${loaded}）`;
    }
    return typeof charactersTotal === "number" ? `${loaded} 人` : `已加载 ${loaded} 人`;
  }

  return (
    <EntityDetailLayout
      main={
        <>
          <EntityDetailHeader
            kind={entry.kind}
            icon={<Shield size={30} />}
            name={displayName}
            kindLabel={kindLabel}
            archived={archived}
            editLabel="编辑势力/组织条目"
            onEdit={onEdit}
            meta={
              <>
                <EntityMetaItem icon={<Shield size={12} aria-hidden="true" />}>
                  类型：{kindLabel}
                </EntityMetaItem>
                <EntityMetaItem icon={<Users size={12} aria-hidden="true" />}>
                  核心成员：{memberCountText() ?? "暂未提供"}
                </EntityMetaItem>
                <EntityMetaItem icon={<BookOpen size={12} aria-hidden="true" />}>
                  所属机构：<span className="novel-entity-placeholder">暂未提供</span>
                </EntityMetaItem>
              </>
            }
          />

          {/* ── 简介 + 标签：描述只在这里出现一次 ── */}
          <EntityDetailCard title="组织简介" ariaLabel="组织简介">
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

          {/* ── 基础信息：真实字段 + 类型专属的组织目标占位 ── */}
          <EntityDetailCard title="基础信息" ariaLabel="基础信息">
            <EntityFieldList>
              <EntityField label="正式名称">{displayName}</EntityField>
              <EntityField label="简称" placeholder />
              <EntityField label="类型">{kindLabel}</EntityField>
              <EntityField label="所属机构" placeholder />
              <EntityField label="成立时间" placeholder />
              <EntityField label="重要性" placeholder />
              <EntityField label="当前状态" placeholder />
              <EntityField label="组织目标" placeholder />
            </EntityFieldList>
          </EntityDetailCard>

          {/* ── 核心特征：无字段 ── */}
          <EntityDetailCard title="核心特征" ariaLabel="核心特征">
            <p className="novel-entity-placeholder">暂未提供核心特征</p>
          </EntityDetailCard>

          {/* ── 成员（主要角色）：稳定势力关联；旧字段缺失时标记降级 ── */}
          <EntityDetailCard
            title="成员（主要角色）"
            ariaLabel="成员（主要角色）"
            hint="按人物档案中明确关联的势力汇总；阵营文字不会自动建立成员关系"
          >
            {!derived ? (
              <p className="novel-entity-placeholder">
                人物档案未加载/读取失败，成员暂未提供
              </p>
            ) : members.length === 0 ? (
              <p className="novel-entity-placeholder">
                暂无成员记录；可在人物档案中选择本势力建立关联。
              </p>
            ) : (
              <div className="novel-faction-members">
                {members.map((member) => (
                  <MemberCard key={member.id} member={member} />
                ))}
              </div>
            )}
            {legacy && <p className="novel-meta">旧版记录未提供稳定关联，以上仅为已加载范围内的文字匹配；请在人物档案中确认势力。</p>}
            {props.charactersMoreError && <p className="novel-inline-error" role="alert">加载成员失败：{props.charactersMoreError}</p>}
            {(charactersTruncated || props.charactersMoreError) && props.onLoadMoreCharacters && <button type="button"
              className="novel-btn" disabled={props.charactersLoadingMore} onClick={props.onLoadMoreCharacters}>
              {props.charactersLoadingMore ? "正在加载成员…" : props.charactersMoreError ? "重试加载成员" : "加载更多成员"}
            </button>}
          </EntityDetailCard>

          {/* ── 近期动态：本地无时间/动态表，整块占位 ── */}
          <EntityDetailCard title="近期动态" ariaLabel="近期动态">
            <p className="novel-entity-placeholder">暂未提供近期动态记录</p>
          </EntityDetailCard>

          {/* ── 章节引用：共享 RefSection，回灌 refs 保证其它区块同步 ── */}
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
      rail={
        <>
          {/* ── 组织关系图：本地无势力间关系字段，不渲染假节点 ── */}
          <EntityDetailCard title="组织关系图" ariaLabel="组织关系图">
            <p className="novel-entity-placeholder">
              暂未提供组织关系数据（本地未接入势力间关系字段）
            </p>
          </EntityDetailCard>

          {/* ── 关联内容计数：只有相关人物与关联章节来自可核对派生 ── */}
          <EntityDetailCard title="关联内容" ariaLabel="关联内容">
            <div className="novel-faction-count-grid">
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <Users size={14} />
                </span>
                <span className="novel-faction-count-label">相关人物</span>
                <span className="novel-faction-count-value">
                  {memberCountText() ?? (
                    <span className="novel-entity-placeholder">暂未提供</span>
                  )}
                </span>
              </div>
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <MapPin size={14} />
                </span>
                <span className="novel-faction-count-label">相关地点</span>
                <span className="novel-faction-count-value">
                  <span className="novel-entity-placeholder">暂未提供</span>
                </span>
              </div>
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <CalendarDays size={14} />
                </span>
                <span className="novel-faction-count-label">相关事件</span>
                <span className="novel-faction-count-value">
                  <span className="novel-entity-placeholder">暂未提供</span>
                </span>
              </div>
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <Sparkles size={14} />
                </span>
                <span className="novel-faction-count-label">相关规则</span>
                <span className="novel-faction-count-value">
                  <span className="novel-entity-placeholder">暂未提供</span>
                </span>
              </div>
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <Package size={14} />
                </span>
                <span className="novel-faction-count-label">相关物品 / 资源</span>
                <span className="novel-faction-count-value">
                  <span className="novel-entity-placeholder">暂未提供</span>
                </span>
              </div>
              <div className="novel-faction-count-row">
                <span className="novel-faction-count-icon" aria-hidden="true">
                  <BookOpen size={14} />
                </span>
                <span className="novel-faction-count-label">关联章节</span>
                <span className="novel-faction-count-value">{chapterCount} 章</span>
              </div>
            </div>
          </EntityDetailCard>
        </>
      }
    />
  );
}

/** 成员头像卡：本地无头像字段，首字占位 + 语义色块，不写真假照片。 */
function MemberCard({ member }: { member: NovelCharacter }) {
  const name = member.name.trim() || "未命名";
  const alias = member.aliases.trim();
  return (
    <div className="novel-faction-member">
      <span className="novel-faction-avatar" aria-hidden="true">
        {name.slice(0, 1) || "?"}
      </span>
      <span className="novel-faction-member-name">{name}</span>
      {alias && <span className="novel-faction-member-alias">{alias}</span>}
    </div>
  );
}
