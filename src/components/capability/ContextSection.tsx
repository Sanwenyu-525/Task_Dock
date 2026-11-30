//! 项目上下文工作台（E2 · v118）：Profile 列表 + 资源配置 + 真实装配预览 + 任务级绑定。
//!
//! 数据契约冻结：只调用 bridge v118 段的上下文命令；装配走后端 `capabilityContextPreview`，
//! 本页不自行拼装上下文，也不修改 `agent_access::context` 权限逻辑。

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Copy, FileSearch, Trash2 } from "lucide-react";
import {
  capabilityContextDelete,
  capabilityContextDuplicate,
  capabilityContextGet,
  capabilityContextList,
  capabilityContextOrphanToGlobal,
  capabilityContextPreview,
  capabilityContextSave,
  capabilityContextSetDefault,
  capabilityContextTaskBindingGet,
  capabilityContextTaskBindingSet,
  capabilityPickerOptions,
  workspaceProjectList,
  type CapabilityAssemblyPreview,
  type CapabilityContextProfile,
  type CapabilityContextTaskBinding,
  type CapabilityPickerOptions,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { ConfirmDialog, EmptyState } from "../ui";
import "./context/context.css";
import ProfileList from "./context/ProfileList";
import ResourceConfigPanel from "./context/ResourceConfigPanel";
import AssemblyPreviewPanel from "./context/AssemblyPreviewPanel";
import TaskBindingPanel from "./context/TaskBindingPanel";
import { EMPTY_CONFIG, type ContextDraft } from "./context/shared";

interface PreviewState {
  data: CapabilityAssemblyPreview | null;
  loading: boolean;
  error: string | null;
}

const IDLE_PREVIEW: PreviewState = { data: null, loading: false, error: null };

export default function ContextSection() {
  const { t } = useLocale();
  const [profiles, setProfiles] = useState<CapabilityContextProfile[]>([]);
  const [options, setOptions] = useState<CapabilityPickerOptions | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ContextDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const [preview, setPreview] = useState<PreviewState>(IDLE_PREVIEW);
  const [query, setQuery] = useState("");
  const [maxChars, setMaxChars] = useState("4000");

  const [binding, setBinding] = useState<CapabilityContextTaskBinding | null>(null);
  const [bindingBusy, setBindingBusy] = useState(false);

  const [discardTarget, setDiscardTarget] = useState<{ target: string | null } | "new" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const loadProfiles = useCallback(async () => {
    const next = await capabilityContextList();
    setProfiles(next);
    return next;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextProfiles, picked, projectResponse] = await Promise.all([
        loadProfiles(),
        capabilityPickerOptions(null).catch(() => null),
        workspaceProjectList().catch(() => ({ projects: [] })),
      ]);
      setProfiles(nextProfiles);
      setOptions(picked);
      setProjects(projectResponse.projects.map((project) => ({ id: project.id, name: project.name })));
      setSelectedId((previous) =>
        previous && nextProfiles.some((item) => item.id === previous)
          ? previous
          : nextProfiles[0]?.id ?? null,
      );
    } catch (e) {
      setError(t("cap.ctx.loadError", { error: errorMessage(e) }));
    } finally {
      setLoading(false);
    }
  }, [loadProfiles, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // 草稿项目归属变化时，按项目作用域重新拉取选择器候选（后端据此校验归属）。
  useEffect(() => {
    const projectId = draft?.projectId || null;
    let cancelled = false;
    void capabilityPickerOptions(projectId)
      .then((picked) => {
        if (!cancelled) setOptions(picked);
      })
      .catch(() => {
        if (!cancelled) setOptions((current) => current);
      });
    return () => {
      cancelled = true;
    };
  }, [draft?.projectId]);

  const applyProfile = useCallback((profile: CapabilityContextProfile) => {
    setDraft({
      id: profile.id,
      name: profile.name,
      description: profile.description,
      projectId: profile.projectId ?? "",
      scopeKind: profile.scopeKind,
      orphanProjectId: profile.orphanProjectId ?? null,
      isDefault: profile.isDefault,
      config: { ...profile.config },
    });
    setDirty(false);
    setPreview(IDLE_PREVIEW);
    setBinding(null);
  }, []);

  useEffect(() => {
    if (!selectedId) {
      // 新建草稿（无 id）在切换时保留；已保存 Profile 取消选中则清空。
      setDraft((current) => (current && !current.id ? current : null));
      return;
    }
    let alive = true;
    setBusy(true);
    capabilityContextGet(selectedId)
      .then((profile) => {
        if (alive) applyProfile(profile);
      })
      .catch(() => {
        if (!alive) return;
        setError(t("cap.ctx.notFound"));
        void loadProfiles().then((next) => {
          if (alive) setProfiles(next);
        });
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, applyProfile, loadProfiles, t]);

  // 草稿未保存时，关闭/刷新页面前浏览器原生兜底提示，不静默丢失草稿。
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const projectName = useCallback(
    (id: string | null) =>
      id ? projects.find((project) => project.id === id)?.name ?? null : null,
    [projects],
  );

  function patchDraft(patch: Partial<ContextDraft>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
  }

  function patchConfig(patch: Partial<ContextDraft["config"]>) {
    setDraft((current) =>
      current ? { ...current, config: { ...current.config, ...patch } } : current,
    );
    setDirty(true);
  }

  /** 切换前草稿保护：有未保存修改时先弹确认，不静默丢失。 */
  function requestSelect(id: string | null) {
    if (dirty) {
      setDiscardTarget(id === null ? "new" : { target: id });
      return;
    }
    setSelectedId(id);
  }

  function confirmDiscard() {
    const target = discardTarget;
    setDiscardTarget(null);
    setDirty(false);
    if (target === "new") {
      startNew();
    } else {
      setSelectedId(target?.target ?? null);
    }
  }

  function startNew() {
    setSelectedId(null);
    setDraft({ name: "", description: "", projectId: "", config: { ...EMPTY_CONFIG } });
    setPreview(IDLE_PREVIEW);
    setBinding(null);
    setDirty(true);
  }

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError(t("cap.ctx.nameRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await capabilityContextSave({
        id: draft.id,
        name: draft.name.trim(),
        description: draft.description,
        projectId: draft.projectId || null,
        config: draft.config,
      });
      setNotice(t("cap.ctx.saved"));
      setDirty(false);
      const next = await loadProfiles();
      setProfiles(next);
      setSelectedId(saved.id);
      applyProfile(saved);
    } catch (e) {
      setError(t("cap.ctx.saveError", { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    if (!draft?.id) return;
    setBusy(true);
    setError(null);
    try {
      const copy = await capabilityContextDuplicate(draft.id);
      setNotice(t("cap.ctx.duplicated"));
      const next = await loadProfiles();
      setProfiles(next);
      setSelectedId(copy.id);
      applyProfile(copy);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!draft?.id) return;
    setBusy(true);
    setError(null);
    try {
      await capabilityContextDelete(draft.id);
      setDeleteOpen(false);
      setSelectedId(null);
      setDraft(null);
      setPreview(IDLE_PREVIEW);
      setNotice(t("cap.ctx.deleted"));
      setProfiles(await loadProfiles());
    } catch (e) {
      setError(t("cap.ctx.deleteError", { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function orphanToGlobal() {
    if (!draft?.id) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await capabilityContextOrphanToGlobal(draft.id);
      setNotice(t("cap.ctx.toGlobalDone"));
      setProfiles(await loadProfiles());
      setSelectedId(saved.id);
      applyProfile(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function setDefault(id: string) {
    setBusy(true);
    setError(null);
    try {
      const saved = await capabilityContextSetDefault(id);
      setNotice(t("cap.ctx.setDefaultDone"));
      setProfiles((current) =>
        current.map((item) =>
          item.id === saved.id ? { ...item, isDefault: saved.isDefault } : item,
        ),
      );
    } catch (e) {
      setError(t("cap.ctx.setDefaultError", { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function runPreview() {
    if (!draft) return;
    setPreview((current) => ({ ...current, loading: true, error: null }));
    try {
      const data = await capabilityContextPreview({
        id: draft.id,
        projectId: draft.projectId || null,
        query: query.trim() || undefined,
        maxChars: Number(maxChars) || undefined,
      });
      setPreview({ data, loading: false, error: null });
    } catch (e) {
      setPreview({ data: null, loading: false, error: t("cap.ctx.previewError", { error: errorMessage(e) }) });
    }
  }

  async function selectTask(taskId: string) {
    setBindingBusy(true);
    setError(null);
    try {
      const bound = await capabilityContextTaskBindingGet(taskId);
      setBinding(bound);
    } catch (e) {
      setError(errorMessage(e));
      setBinding(null);
    } finally {
      setBindingBusy(false);
    }
  }

  async function saveBinding(profileId: string) {
    if (!binding) return;
    setBindingBusy(true);
    setError(null);
    try {
      const saved = await capabilityContextTaskBindingSet(
        binding.taskId,
        profileId,
        binding.projectId,
      );
      setBinding(saved);
      setNotice(t("cap.ctx.bindingSaved"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBindingBusy(false);
    }
  }

  async function unbind() {
    if (!binding) return;
    setBindingBusy(true);
    setError(null);
    try {
      await capabilityContextTaskBindingSet(binding.taskId, "", binding.projectId);
      setBinding(null);
      setNotice(t("cap.ctx.bindingCleared"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBindingBusy(false);
    }
  }

  return (
    <div className="cap-section ctx-section">
      <div className="cap-toolbar">
        <strong className="cap-card-title">{t("cap.ctx.listTitle")}</strong>
        <span className="cap-toolbar-spacer" />
        {dirty ? <span className="cap-muted">{t("cap.ctx.unsaved")}</span> : null}
      </div>

      {notice ? <p className="cap-muted" role="status">{notice}</p> : null}
      {error ? (
        <div className="cap-warning" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="cap-split ctx-split">
        <div className="cap-col">
          <div className="cap-col-head">
            <span>{t("cap.ctx.profiles")}</span>
            <span className="cap-muted">{profiles.length}</span>
          </div>
          {loading ? (
            <p className="cap-muted">{t("cap.ctx.optionsLoading")}</p>
          ) : profiles.length === 0 ? (
            <EmptyState
              title={t("cap.ctx.empty")}
              hint={t("cap.ctx.emptyHint")}
              icon={<FileSearch size={18} />}
              action={
                <button type="button" className="btn sm primary" onClick={startNew}>
                  {t("cap.ctx.new")}
                </button>
              }
            />
          ) : (
            <ProfileList
              t={t}
              profiles={profiles}
              selectedId={selectedId}
              busy={busy}
              onSelect={requestSelect}
              onNew={() => requestSelect(null)}
              onSetDefault={setDefault}
            />
          )}
        </div>

        {draft ? (
          <>
            <div className="cap-col ctx-main-col">
              <div className="cap-toolbar">
                <span className="cap-list-title cap-ellipsis">
                  {draft.id ? draft.name || t("cap.ctx.untitled") : t("cap.ctx.new")}
                </span>
                {dirty ? <span className="cap-muted">{t("cap.ctx.unsaved")}</span> : null}
                <span className="cap-toolbar-spacer" />
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={busy || !draft.name.trim()}
                  onClick={() => void save()}
                >
                  {t("cap.save")}
                </button>
                {draft.id ? (
                  <>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => void duplicate()}>
                      <Copy size={12} aria-hidden="true" /> {t("cap.duplicate")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => setDeleteOpen(true)}>
                      <Trash2 size={12} aria-hidden="true" /> {t("cap.delete")}
                    </button>
                  </>
                ) : null}
              </div>
              <ResourceConfigPanel
                t={t}
                draft={draft}
                options={options}
                projects={projects}
                busy={busy}
                onDraftPatch={patchDraft}
                onConfigPatch={patchConfig}
                onOrphanToGlobal={orphanToGlobal}
              />
            </div>
            <div className="cap-col ctx-preview-col">
              <AssemblyPreviewPanel
                t={t}
                preview={preview.data}
                loading={preview.loading}
                error={preview.error}
                query={query}
                maxChars={maxChars}
                projectName={projectName(draft.projectId || null)}
                onQueryChange={setQuery}
                onMaxCharsChange={setMaxChars}
                onRun={() => void runPreview()}
              />
            </div>
          </>
        ) : (
          <div className="cap-col">
            <EmptyState title={t("cap.ctx.select")} hint={t("cap.ctx.selectHint")} />
          </div>
        )}
      </div>

      {draft ? (
        <TaskBindingPanel
          t={t}
          tasks={options?.tasks ?? []}
          profiles={profiles}
          binding={binding}
          busy={bindingBusy}
          onTaskSelect={selectTask}
          onSave={saveBinding}
          onUnbind={unbind}
        />
      ) : null}

      <p className="cap-muted ctx-agent-note">{t("cap.ctx.agentAccessNote")}</p>

      <ConfirmDialog
        open={discardTarget !== null}
        title={t("cap.ctx.discardTitle")}
        detail={t("cap.ctx.discardDetail")}
        busy={busy}
        confirmLabel={t("cap.ctx.discardTitle")}
        cancelLabel={t("common.cancel")}
        onConfirm={confirmDiscard}
        onCancel={() => setDiscardTarget(null)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={t("cap.ctx.deleteTitle", { name: draft?.name ?? "" })}
        detail={
          draft?.isDefault
            ? `${t("cap.ctx.deleteDetail")} ${t("cap.ctx.defaultDeleteHint")}`
            : t("cap.ctx.deleteDetail")
        }
        danger
        busy={busy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void remove()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
}
