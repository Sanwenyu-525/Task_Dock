import { ArrowRight, BookOpen } from "lucide-react";
import type { KnowledgeListScope } from "../../../lib/bridge";
import { useOptionalProjectContext } from "../../../workbench/ProjectContext";
import { EmptyState } from "../../ui";
import type { Translator } from "./shared";

interface KnowledgeScopeStatusProps {
  t: Translator;
  scope: KnowledgeListScope;
  projectId: string | null;
  projects: ReadonlyArray<{ id: string; name: string }>;
  otherScopesHaveBases: boolean;
  loading: boolean;
  error: string | null;
  onShowAll: () => void;
  onRetry: () => void;
}

export default function KnowledgeScopeStatus({
  t, scope, projectId, projects, otherScopesHaveBases, loading, error, onShowAll, onRetry,
}: KnowledgeScopeStatusProps) {
  const currentProject = useOptionalProjectContext()?.selectedProject;
  const projectName = projectId && (currentProject?.id === projectId
    ? currentProject.name
    : projects.find(({ id }) => id === projectId)?.name);
  const scopeText = scope === "all" ? "cap.kb.onboarding" : (`cap.kb.scopeEmpty.${scope}` as const);
  const title = scope === "project" && projectName
    ? t("cap.kb.scopeEmpty.projectNamedTitle", { name: projectName })
    : t(`${scopeText}.title`);
  return (
    <div className="cap-col kb-scope-status">
      {loading ? (
        <EmptyState role="status" title={t("cap.kb.loading")} />
      ) : error ? (
        <EmptyState
          role="alert"
          title={t("cap.kb.listsLoadError")}
          hint={error}
          action={<button type="button" className="btn sm" onClick={onRetry}>{t("common.retry")}</button>}
        />
      ) : (
        <div className="kb-scope-empty">
          <span className="kb-scope-empty-icon" aria-hidden="true"><BookOpen size={24} /></span>
          <h3>{title}</h3>
          <p>{t(`${scopeText}.hint`)}</p>
          {otherScopesHaveBases ? (
            <div className="kb-scope-empty-actions">
              <button type="button" className="btn sm" onClick={onShowAll}>
                {t("cap.kb.scopeEmpty.showAll")}
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
