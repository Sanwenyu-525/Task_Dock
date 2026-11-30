//! 上下文 Profile 列表（左栏）。
//!
//! 默认身份只以后端返回的 `isDefault` 为准；不按 `updatedAt` 最近排序推断默认。

import { Plus, Star } from "lucide-react";
import { StatusBadge } from "../../ui";
import type { CapabilityContextProfile } from "../../../lib/bridge";
import {
  entrySummary,
  scopeLabel,
  scopeTone,
  type Translator,
} from "./shared";

export interface ProfileListProps {
  t: Translator;
  profiles: readonly CapabilityContextProfile[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSetDefault: (id: string) => void;
}

export default function ProfileList({
  t,
  profiles,
  selectedId,
  busy,
  onSelect,
  onNew,
  onSetDefault,
}: ProfileListProps) {
  return (
    <>
      <div className="cap-list">
        {profiles.map((profile) => (
          <div
            key={profile.id}
            className={`cap-list-item${profile.id === selectedId ? " active" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => onSelect(profile.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(profile.id);
              }
            }}
          >
            <span className="cap-list-title">
              <span className="cap-ellipsis">{profile.name}</span>
              {profile.isDefault ? (
                <StatusBadge tone="success" size="sm">
                  <Star size={10} aria-hidden="true" /> {t("cap.ctx.defaultBadge")}
                </StatusBadge>
              ) : null}
              <StatusBadge tone={scopeTone(profile.scopeKind)} size="sm">
                {scopeLabel(t, profile.scopeKind)}
              </StatusBadge>
            </span>
            <span className="cap-list-meta">{entrySummary(t, profile)}</span>
            {!profile.isDefault ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  onSetDefault(profile.id);
                }}
              >
                <Star size={11} aria-hidden="true" /> {t("cap.ctx.setDefault")}
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <button type="button" className="btn sm primary" disabled={busy} onClick={onNew}>
        <Plus size={13} aria-hidden="true" /> {t("cap.ctx.new")}
      </button>
    </>
  );
}
