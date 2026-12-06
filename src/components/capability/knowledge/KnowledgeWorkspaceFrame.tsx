import { PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { useId, useState, type ReactNode, type Ref } from "react";
import type { KnowledgeListScope } from "../../../lib/bridge";
import type { Translator } from "./shared";

export type KnowledgeMobilePane = "nav" | "list" | "detail";

interface KnowledgeWorkspaceFrameProps {
  t: Translator;
  scope: KnowledgeListScope;
  activeProjectId: string | null;
  mobilePane: KnowledgeMobilePane;
  hasSelectedBase: boolean;
  hasDetail: boolean;
  navigation: ReactNode;
  children: ReactNode;
  allScopesButton: Ref<HTMLButtonElement>;
  onScopeChange: (scope: KnowledgeListScope) => void;
  onCreate: () => void;
}

const SCOPES = ["all", "global", "project", "unowned"] as const;

export default function KnowledgeWorkspaceFrame({
  t, scope, activeProjectId, mobilePane, hasSelectedBase, hasDetail, navigation, children,
  allScopesButton, onScopeChange, onCreate,
}: KnowledgeWorkspaceFrameProps) {
  const navId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const className = `cap-section knowledge-section${collapsed ? " nav-collapsed" : ""}${
    hasSelectedBase ? "" : " without-base"}${hasDetail ? " has-detail" : ""}`;
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = t(collapsed ? "cap.kb.expand" : "cap.kb.collapse");

  return (
    <div className={className} data-pane={mobilePane}>
      <div className="kb-workspace-toolbar">
        <div className="kb-workspace-controls">
          {navigation ? (
            <button
              type="button"
              className="icon-btn kb-toggle-nav"
              data-tip={toggleLabel}
              aria-label={toggleLabel}
              aria-controls={navId}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              <ToggleIcon size={17} aria-hidden="true" />
            </button>
          ) : null}
          <div className="kb-workspace-scopes" role="group" aria-label={t("cap.kb.scopeLabel")}>
            {SCOPES.map((value) => (
              <button
                type="button"
                className="kb-scope-option"
                key={value}
                ref={value === "all" ? allScopesButton : undefined}
                aria-pressed={scope === value}
                disabled={value === "project" && !activeProjectId}
                data-tip={value === "project" && !activeProjectId ? t("cap.kb.scope.projectNone") : undefined}
                onClick={() => onScopeChange(value)}
              >
                {t(`cap.kb.scope.${value}`)}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="btn sm primary" onClick={onCreate}>
          <Plus size={16} aria-hidden="true" />
          {t("cap.kb.new")}
        </button>
      </div>
      {navigation ? (
        <div id={navId} className={`kb-nav-slot${collapsed ? " is-collapsed" : ""}`}>
          {navigation}
        </div>
      ) : null}
      {children}
    </div>
  );
}
