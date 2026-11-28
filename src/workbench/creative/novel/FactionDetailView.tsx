//! 势力/组织详情只读视图（kind=faction）。
//!
//! 由 WorldviewPanel 在「世界观条目 kind=faction 且未进入编辑表单」时分派；
//! 点编辑交回 WorldviewPanel 切表单，本视图不写表单、不二次反查同一份数据。
//!
//! ## 数据诚实口径（与 settingDetailProps.ts 一致，禁止放宽）
//! - 真实字段：entry.name / description / tags / kind；refs（章节引用）；
//!   characters（面板已按本势力精确过滤的成员快照）。`entries` 为同类条目已加载窗口，
//!   本视图不消费；人物关系本轮不加载，视图不得据此显示「0 条关系」。
//! - 可核对派生：成员 = characters[].faction 与条目名 trim 后精确相等（deriveFactionMembers）；
//!   关联章节数 = countRefChapters(refs)。
//! - 本地无字段（简称、所属机构、成立时间、重要性、当前状态、核心特征、近期动态、
//!   势力间关系图、相关地点/事件/规则/物品、组织架构、头像图片）一律「暂未提供」，
//!   不编造计数、星级、日期、关系节点、图集或跳转链接。

import {
  BookOpen,
  CalendarDays,
  MapPin,
  Package,
  Pencil,
  Shield,
  Sparkles,
  Users,
} from "lucide-react";
import { RefSection } from "./RefSection";
import { ArchivedBanner } from "./shared";
import { WORLDVIEW_KIND_LABELS, type NovelCharacter } from "./types";
import {
  countRefChapters,
  deriveFactionMembers,
  type SettingDetailProps,
} from "./settingDetailProps";
import "./factionDetail.css";

/** 字段表行：取值无字段时统一占位，不渲染假数据。 */
function FactionField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="novel-faction-field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function FactionPlaceholder({ text }: { text: string }) {
  return <span className="novel-faction-placeholder">{text}</span>;
}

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
  const { members, derived } = deriveFactionMembers(entry.name, characters, charactersLoaded);
  const chapterCount = countRefChapters(refs);
  const description = entry.description.trim();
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
    if (charactersTruncated === true) {
      const total = typeof charactersTotal === "number" ? charactersTotal : loaded;
      return `已加载 ${loaded} / 共 ${total} 人（还有未加载成员）`;
    }
    if (typeof charactersTotal === "number" && charactersTotal !== loaded) {
      return `${charactersTotal} 人（已加载 ${loaded}）`;
    }
    return `${loaded} 人`;
  }

  return (
    <div className="novel-faction-layout">
      <div className="novel-faction-main">
        {archived && <ArchivedBanner />}

        {/* ── 详情头部：封面占位 + 名称/类型 + 元信息 + 简介 + 标签 ── */}
        <header className="novel-faction-card novel-faction-head">
          <span className="novel-faction-cover" aria-hidden="true">
            <Shield size={30} />
          </span>
          <div className="novel-faction-head-id">
            <div className="novel-faction-title-row">
              <strong className="novel-faction-title">{displayName}</strong>
              <span className="novel-chip">{kindLabel}</span>
            </div>
            <div className="novel-faction-meta">
              <span className="novel-faction-meta-item">
                <Shield size={12} aria-hidden="true" />
                类型：{kindLabel}
              </span>
              <span className="novel-faction-meta-item">
                <Users size={12} aria-hidden="true" />
                核心成员：{memberCountText() ?? "暂未提供"}
              </span>
              <span className="novel-faction-meta-item">
                <BookOpen size={12} aria-hidden="true" />
                所属机构：<FactionPlaceholder text="暂未提供" />
              </span>
            </div>
            {description ? (
              <p className="novel-faction-desc">{description}</p>
            ) : (
              <p className="novel-faction-placeholder">暂未提供简介</p>
            )}
            <div className="novel-faction-tags">
              {entry.tags.length > 0 ? (
                entry.tags.map((tag) => (
                  <span key={tag} className="novel-chip novel-chip-sm">
                    {tag}
                  </span>
                ))
              ) : (
                <span className="novel-faction-placeholder">暂未设置标签</span>
              )}
            </div>
          </div>
          <div className="novel-faction-actions">
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={archived}
              aria-label="编辑势力/组织条目"
              aria-disabled={archived}
              onClick={onEdit}
            >
              <Pencil size={13} aria-hidden="true" />
              编辑
            </button>
          </div>
        </header>

        {/* ── 基础信息 dl：本地无字段的行统一占位 ── */}
        <section className="novel-faction-card" aria-label="基础信息">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">基础信息</h3>
          </header>
          <dl className="novel-faction-fields">
            <FactionField label="正式名称">{displayName}</FactionField>
            <FactionField label="简称">
              <FactionPlaceholder text="暂未提供" />
            </FactionField>
            <FactionField label="类型">{kindLabel}</FactionField>
            <FactionField label="所属机构">
              <FactionPlaceholder text="暂未提供" />
            </FactionField>
            <FactionField label="成立时间">
              <FactionPlaceholder text="暂未提供" />
            </FactionField>
            <FactionField label="重要性">
              <FactionPlaceholder text="暂未提供" />
            </FactionField>
            <FactionField label="当前状态">
              <FactionPlaceholder text="暂未提供" />
            </FactionField>
          </dl>
        </section>

        {/* ── 组织简介 + 核心特征 ── */}
        <section className="novel-faction-card" aria-label="组织简介">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">组织简介</h3>
          </header>
          {description ? (
            <p className="novel-faction-desc">{description}</p>
          ) : (
            <p className="novel-faction-placeholder">暂未提供简介</p>
          )}
          <div className="novel-faction-sub">
            <h4 className="novel-faction-sub-title">核心特征</h4>
            <p className="novel-faction-placeholder">暂未提供核心特征</p>
          </div>
        </section>

        {/* ── 成员（主要角色）：按人物档案『所属组织』精确匹配派生 ── */}
        <section className="novel-faction-card" aria-label="成员（主要角色）">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">成员（主要角色）</h3>
            <span className="novel-faction-hint">按人物档案「所属组织」精确匹配</span>
          </header>
          {!derived ? (
            <p className="novel-faction-placeholder">人物档案未加载/读取失败，成员暂未提供</p>
          ) : members.length === 0 ? (
            <p className="novel-faction-placeholder">按人物档案「所属组织」精确匹配，暂无成员记录</p>
          ) : (
            <div className="novel-faction-members">
              {members.map((member) => (
                <MemberCard key={member.id} member={member} />
              ))}
            </div>
          )}
        </section>

        {/* ── 近期动态：本地无时间/动态表，整块占位 ── */}
        <section className="novel-faction-card" aria-label="近期动态">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">近期动态</h3>
          </header>
          <p className="novel-faction-placeholder">暂未提供近期动态记录</p>
        </section>

        {/* ── 章节引用：共享 RefSection，回灌 refs 保证其它区块同步 ── */}
        <RefSection
          projectId={projectId}
          entityType="worldview"
          entityId={entry.id}
          disabled={archived}
          onNotice={onNotice}
          title="关联章节"
          onRefsChange={onRefsChange}
        />
      </div>

      <aside className="novel-faction-rail">
        {/* ── 组织关系图：本地无势力间关系字段，不渲染假节点 ── */}
        <section className="novel-faction-card" aria-label="组织关系图">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">组织关系图</h3>
          </header>
          <p className="novel-faction-placeholder">暂未提供组织关系数据（本地未接入势力间关系字段）</p>
        </section>

        {/* ── 关联内容计数：只有相关人物与关联章节来自可核对派生 ── */}
        <section className="novel-faction-card" aria-label="关联内容">
          <header className="novel-faction-card-head">
            <h3 className="novel-faction-card-title">关联内容</h3>
          </header>
          <div className="novel-faction-count-grid">
            <div className="novel-faction-count-row">
              <span className="novel-faction-count-icon" aria-hidden="true">
                <Users size={14} />
              </span>
              <span className="novel-faction-count-label">相关人物</span>
              <span className="novel-faction-count-value">
                {memberCountText() ?? <FactionPlaceholder text="暂未提供" />}
              </span>
            </div>
            <div className="novel-faction-count-row">
              <span className="novel-faction-count-icon" aria-hidden="true">
                <MapPin size={14} />
              </span>
              <span className="novel-faction-count-label">相关地点</span>
              <span className="novel-faction-count-value">
                <FactionPlaceholder text="暂未提供" />
              </span>
            </div>
            <div className="novel-faction-count-row">
              <span className="novel-faction-count-icon" aria-hidden="true">
                <CalendarDays size={14} />
              </span>
              <span className="novel-faction-count-label">相关事件</span>
              <span className="novel-faction-count-value">
                <FactionPlaceholder text="暂未提供" />
              </span>
            </div>
            <div className="novel-faction-count-row">
              <span className="novel-faction-count-icon" aria-hidden="true">
                <Sparkles size={14} />
              </span>
              <span className="novel-faction-count-label">相关规则</span>
              <span className="novel-faction-count-value">
                <FactionPlaceholder text="暂未提供" />
              </span>
            </div>
            <div className="novel-faction-count-row">
              <span className="novel-faction-count-icon" aria-hidden="true">
                <Package size={14} />
              </span>
              <span className="novel-faction-count-label">相关物品 / 资源</span>
              <span className="novel-faction-count-value">
                <FactionPlaceholder text="暂未提供" />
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
        </section>
      </aside>
    </div>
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
