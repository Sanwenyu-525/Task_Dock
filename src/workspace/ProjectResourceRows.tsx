import { BookOpen, FolderOpen, Unlink } from "lucide-react";
import { useState } from "react";
import type { WorkspaceResourceLink } from "../lib/bridge";
import { formatLocalizedDateTime } from "../i18n/format";
import { ProjectResourceSource } from "./ProjectResourceSource";

const KIND_LABEL = { note: "笔记", agent_session: "Agent 会话", artifact: "产物" };

export function ProjectResourceRows({ projectId, links, archived, onRemove, onNavigateAway, withResearchOrigin,
  onCreateResearchNote }: {
  projectId: string;
  links: readonly WorkspaceResourceLink[];
  archived: boolean;
  onRemove?: (link: WorkspaceResourceLink) => void;
  onNavigateAway?: () => void;
  withResearchOrigin?: boolean;
  onCreateResearchNote?: (link: WorkspaceResourceLink) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const scopedLinks = links.filter((link) => link.projectId === projectId);
  const source = scopedLinks.find((link) => link.id === openId && link.targetExists);

  return (
    <>
      <ul className="ws-resource-list">
        {scopedLinks.map((link) => {
          const label = link.label || link.target;
          const note = link.kind === "note";
          const canOpen = link.targetExists && (note || link.kind === "artifact");
          return (
            <li key={link.id} className={`ws-resource-row${link.targetExists ? "" : " is-missing"}`}>
              <span className={`ws-resource-kind is-${link.kind}`}>{KIND_LABEL[link.kind]}</span>
              <span className="ws-resource-main">
                <span className="ws-resource-label" title={label}>{label}</span>
                <span className="ws-resource-target" title={link.target}>
                  {link.target.length > 72 ? `${link.target.slice(0, 72)}…` : link.target}
                </span>
              </span>
              {!link.targetExists && <span className="ws-resource-missing">当前不可用</span>}
              <span className="ws-resource-time">{formatLocalizedDateTime(link.updatedAt)}</span>
              {canOpen && (
                <button type="button" className="ws-btn ws-btn-quiet"
                  aria-label={note ? `查看原笔记 ${label}` : `打开资料 ${label}`}
                  onClick={() => setOpenId(link.id)}>
                  {note ? <BookOpen size={13} aria-hidden="true" /> : <FolderOpen size={13} aria-hidden="true" />}
                  {note ? "查看原文" : "打开资料"}
                </button>
              )}
              {onCreateResearchNote && !archived && link.targetExists && link.kind === "artifact" &&
                /\.(txt|md|markdown)$/i.test(link.target) && (
                <button type="button" className="ws-btn ws-btn-quiet"
                  aria-label={`记调研笔记 ${label}`} onClick={() => onCreateResearchNote(link)}>
                  记调研笔记
                </button>
              )}
              {onRemove && <button type="button" className="ws-btn ws-btn-quiet"
                aria-label={`解除与 ${label} 的关联`} data-tip="解除关联（不删除目标）"
                disabled={archived} onClick={() => onRemove(link)}>
                <Unlink size={13} aria-hidden="true" />
              </button>}
            </li>
          );
        })}
      </ul>
      {source && <ProjectResourceSource key={`${source.id}:${source.target}`} link={source}
        onClose={() => setOpenId(null)} onNavigateAway={onNavigateAway} withResearchOrigin={withResearchOrigin} />}
    </>
  );
}
