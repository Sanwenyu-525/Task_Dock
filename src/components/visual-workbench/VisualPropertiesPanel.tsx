import { ChevronRight, Trash2 } from "lucide-react";
import { Select, StatusBadge } from "../ui";
import VisualTemplateOriginDetails from "./VisualTemplateOriginDetails";
import type { VisualDocument, VisualLink } from "../../lib/collab";
import {
  KIND_LABEL,
  LINK_KIND_LABEL,
  RELATION_LABEL,
  formatTime,
} from "./visual-workbench-model";

const statusLabels: Record<string, string> = {
  draft: "草稿", published: "已发布", archived: "已归档",
};
const authorLabels: Record<string, string> = {
  manual: "人工创作", ai_generated: "AI 生成", ai_assisted: "AI 辅助",
  agent_authored: "Agent 创作", imported: "导入",
};

export interface VisualPropertiesPanelProps {
  selected: VisualDocument | null;
  links: VisualLink[];
  archived: boolean;
  linksBusy: boolean;
  linkKind: VisualLink["targetKind"];
  linkTarget: string;
  linkRelation: VisualLink["relation"];
  onLinkKind: (value: VisualLink["targetKind"]) => void;
  onLinkTarget: (value: string) => void;
  onLinkRelation: (value: VisualLink["relation"]) => void;
  onAddLink: () => void;
  onRemoveLink: (id: string) => void;
  onCollapse: () => void;
}

export default function VisualPropertiesPanel({
  selected,
  links,
  archived,
  linksBusy,
  linkKind,
  linkTarget,
  linkRelation,
  onLinkKind,
  onLinkTarget,
  onLinkRelation,
  onAddLink,
  onRemoveLink,
  onCollapse,
}: VisualPropertiesPanelProps) {
  return (
    <aside className="vwb-side vwb-right" aria-label="对象属性与关联">
      <div className="vwb-side-head">
        <strong>对象与关联</strong>
        <button
          className="btn ghost small"
          onClick={onCollapse}
          aria-label="折叠属性栏"
        >
          <ChevronRight size={14} />
        </button>
      </div>
      {selected ? (
        <>
          <div className="vwb-inspector-heading">
            <span className="vwb-muted">当前画布</span>
            <strong>{selected.title}</strong>
          </div>
          <dl className="vwb-props">
            <dt>类型</dt>
            <dd>{KIND_LABEL[selected.kind] ?? selected.kind}</dd>
            <dt>状态</dt>
            <dd><StatusBadge tone={selected.status === "published" ? "success" : "neutral"} size="sm">
              {statusLabels[selected.status] ?? selected.status}
            </StatusBadge></dd>
            <dt>版本</dt>
            <dd>
              v{selected.version} · 修订 {selected.revision}
            </dd>
            <dt>来源</dt>
            <dd>{authorLabels[selected.authoringMode] ?? selected.authoringMode}</dd>

            <dt>更新</dt>
            <dd>{formatTime(selected.updatedAt)}</dd>
          </dl>
          {selected.templateOrigin && (
            <div className="vwb-origin-card">
              <strong>创建模板</strong>
              <VisualTemplateOriginDetails key={selected.id} origin={selected.templateOrigin} />
            </div>
          )}
          <div className="vwb-links-head">
            <strong>业务关联</strong>
            <span className="vwb-muted">{links.length}</span>
          </div>
          {links.length ? (
            <ul className="vwb-link-list">
              {links.map((link) => (
                <li key={link.id} className="vwb-link">
                  <span className="vwb-link-main">
                    <strong>{LINK_KIND_LABEL[link.targetKind] ?? link.targetKind}</strong>
                    <span className="vwb-link-target">{link.targetId}</span>
                    <span className="vwb-muted">
                      {RELATION_LABEL[link.relation] ?? link.relation}
                    </span>
                  </span>
                  {!archived ? (
                    <button
                      className="btn ghost small"
                      onClick={() => onRemoveLink(link.id)}
                      disabled={linksBusy}
                      aria-label={`移除关联 ${link.targetId}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <div className="vwb-muted">还没有业务关联。</div>
          )}
          {!archived ? (
            <div className="vwb-link-form">
              <Select
                size="sm"
                value={linkKind}
                onChange={(value) => onLinkKind(value as VisualLink["targetKind"])}
                options={(Object.keys(LINK_KIND_LABEL) as VisualLink["targetKind"][]).map(
                  (value) => ({ value, label: LINK_KIND_LABEL[value] }),
                )}
                ariaLabel="关联对象类型"
              />
              <input
                className="input small"
                value={linkTarget}
                onChange={(event) => onLinkTarget(event.target.value)}
                placeholder="目标对象 ID"
                aria-label="目标对象 ID"
              />
              <Select
                size="sm"
                value={linkRelation}
                onChange={(value) => onLinkRelation(value as VisualLink["relation"])}
                options={(Object.keys(RELATION_LABEL) as VisualLink["relation"][]).map(
                  (value) => ({ value, label: RELATION_LABEL[value] }),
                )}
                ariaLabel="关联关系"
              />
              <button className="btn small" onClick={onAddLink} disabled={linksBusy || !linkTarget.trim()}>
                添加关联
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="vwb-muted">选择画布后查看类型、版本与业务关联。</div>
      )}
    </aside>
  );
}
