//! 项目上下文工作台（E2 · v118）：Profile 列表 + 资源配置 + 真实装配预览 + 任务级绑定。
//!
//! 数据契约冻结：只调用 bridge v118 段的上下文命令；装配走后端 `capabilityContextPreview`，
//! 本页不自行拼装上下文，也不修改 `agent_access::context` 权限逻辑。

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Copy, FileSearch, Trash2 } from "lucide-react";
import {
  capabilityContextDelete,
  capabilityContextDuplicate,
  capabilityContextGet,
  capabilityContextList,
  capabilityContextOrphanToGlobal,
  capabilityContextSave,
  capabilityContextSetDefault,
  capabilityPickerOptions,
  workspaceProjectList,
  type CapabilityContextProfile,
  type CapabilityPickerOptions,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { ConfirmDialog, EmptyState } from "../ui";
import "./context/context.css";
import ProfileList from "./context/ProfileList";
import ResourceConfigPanel from "./context/ResourceConfigPanel";
import AssemblyPreviewPanel from "./context/AssemblyPreviewPanel";
import TaskContextPanel from "./context/TaskContextPanel";
import { EMPTY_CONFIG, profileToDraft, type ContextDraft } from "./context/shared";
import { useContextPreviewBinding } from "./context/useContextPreviewBinding";

export default function ContextSection({ active = true }: { active?: boolean }) {
  const { t } = useLocale();
  const [profiles, setProfiles] = useState<CapabilityContextProfile[]>([]);
  const [options, setOptions] = useState<CapabilityPickerOptions | null>(null);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ContextDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const [query, setQuery] = useState("");
  const [maxChars, setMaxChars] = useState("4000");

  const selectionEpoch = useRef(0);
  const listRequest = useRef(0);
  const initialized = useRef(false);
  const draftRef = useRef(draft);
  const dirtyRef = useRef(dirty);
  draftRef.current = draft;
  dirtyRef.current = dirty;
  const related = useContextPreviewBinding(t, String(selectionEpoch.current), setError, setNotice);
  const { preview } = related;

  const [discardTarget, setDiscardTarget] = useState<{ target: string | null } | "new" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => () => { selectionEpoch.current += 1; listRequest.current += 1; }, []);

  const loadProfiles = useCallback(async () => {
    const request = ++listRequest.current;
    const next = await capabilityContextList();
    if (request === listRequest.current) setProfiles(next);
    return next;
  }, []);

  const load = useCallback(async () => {
    const epoch = selectionEpoch.current;
    setLoading(true);
    setError(null);
    try {
      const profilesRequest = loadProfiles();
      const request = listRequest.current;
      const [nextProfiles, projectResponse] = await Promise.all([
        profilesRequest,
        workspaceProjectList().catch(() => ({ projects: [] })),
      ]);
      if (epoch !== selectionEpoch.current || request !== listRequest.current) return;
      setProjects(projectResponse.projects.map((project) => ({ id: project.id, name: project.name })));
      if (!initialized.current) {
        initialized.current = true;
        if (!draftRef.current) setSelectedId(nextProfiles[0]?.id ?? null);
      } else if (draftRef.current?.id && !dirtyRef.current) {
        const selected = nextProfiles.find((profile) => profile.id === draftRef.current?.id);
        if (selected) setDraft(profileToDraft(selected));
      }
    } catch (e) {
      setError(t("cap.ctx.loadError", { error: errorMessage(e) }));
    } finally {
      setLoading(false);
    }
  }, [loadProfiles, t]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  // 草稿项目归属变化时，按项目作用域重新拉取选择器候选（后端据此校验归属）。
  useEffect(() => {
    if (!active) return;
    setOptions(null);
    setOptionsLoading(true);
    const projectId = draft?.projectId || null;
    let cancelled = false;
    void capabilityPickerOptions(projectId)
      .then((picked) => {
        if (!cancelled) setOptions(picked);
      })
      .catch((e) => {
        if (!cancelled) setError(t("cap.ctx.optionsError", { error: errorMessage(e) }));
      })
      .finally(() => {
        if (!cancelled) setOptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, draft?.projectId, t]);

  const applyProfile = useCallback((profile: CapabilityContextProfile) => {
    setDraft(profileToDraft(profile));
    setDirty(false);
  }, []);

  useEffect(() => {
    if (!active || !selectedId || dirtyRef.current) return;
    if (draftRef.current?.id === selectedId) return;
    let alive = true;
    setBusy(true);
    capabilityContextGet(selectedId)
      .then((profile) => {
        if (alive) applyProfile(profile);
      })
      .catch(() => {
        if (!alive) return;
        setError(t("cap.ctx.notFound"));
        void loadProfiles().catch((e) => { if (alive) setError(errorMessage(e)); });
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [active, selectedId, applyProfile, loadProfiles, t]);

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
    setNotice(null);
    related.reset();
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
  }

  function patchConfig(patch: Partial<ContextDraft["config"]>) {
    setNotice(null);
    related.reset();
    setDraft((current) =>
      current ? { ...current, config: { ...current.config, ...patch } } : current,
    );
    setDirty(true);
  }

  /** 切换前草稿保护：有未保存修改时先弹确认，不静默丢失。 */
  function requestSelect(id: string | null) {
    if (busy || (id !== null && id === selectedId)) return;
    if (dirty) {
      setDiscardTarget(id === null ? "new" : { target: id });
      return;
    }
    if (id === null) startNew();
    else {
      selectionEpoch.current += 1;
      related.reset();
      setSelectedId(id);
    }
  }

  function confirmDiscard() {
    const target = discardTarget;
    setDiscardTarget(null);
    setDirty(false);
    if (target === "new") {
      startNew();
    } else {
      selectionEpoch.current += 1;
      related.reset();
      setSelectedId(target?.target ?? null);
    }
  }

  function startNew() {
    selectionEpoch.current += 1;
    related.reset();
    setSelectedId(null);
    setDraft({ name: "", description: "", projectId: "", config: { ...EMPTY_CONFIG } });
    setDirty(true);
  }

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError(t("cap.ctx.nameRequired"));
      return;
    }
    const epoch = selectionEpoch.current;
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
      if (epoch !== selectionEpoch.current) return null;
      setNotice(t("cap.ctx.saved"));
      setSelectedId(saved.id);
      applyProfile(saved);
      void loadProfiles().catch((e) => setError(errorMessage(e)));
      return saved;
    } catch (e) {
      if (epoch === selectionEpoch.current) setError(t("cap.ctx.saveError", { error: errorMessage(e) }));
      return null;
    } finally {
      if (epoch === selectionEpoch.current) setBusy(false);
    }
  }

  async function duplicate() {
    if (!draft?.id) return;
    const epoch = selectionEpoch.current;
    setBusy(true);
    setError(null);
    try {
      const copy = await capabilityContextDuplicate(draft.id);
      if (epoch !== selectionEpoch.current) return;
      setNotice(t("cap.ctx.duplicated"));
      await loadProfiles();
      selectionEpoch.current += 1;
      related.reset();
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
      selectionEpoch.current += 1;
      setDeleteOpen(false);
      setSelectedId(null);
      setDraft(null);
      setDirty(false);
      related.reset();
      setNotice(t("cap.ctx.deleted"));
      await loadProfiles();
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
      await loadProfiles();
      selectionEpoch.current += 1;
      related.reset();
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
      const sameScope = (item: { scopeKind?: CapabilityContextProfile["scopeKind"]; projectId?: string | null }) =>
        (item.scopeKind ?? (item.projectId ? "project" : "global")) === saved.scopeKind &&
        (item.projectId || null) === (saved.projectId || null);
      setProfiles((current) => current.map((item) => item.id === saved.id
        ? { ...item, isDefault: saved.isDefault }
        : sameScope(item) ? { ...item, isDefault: false } : item));
      setDraft((current) => current ? current.id === saved.id
        ? { ...current, isDefault: saved.isDefault }
        : sameScope(current) ? { ...current, isDefault: false } : current : current);
    } catch (e) {
      setError(t("cap.ctx.setDefaultError", { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function runPreview() {
    if (!draft || busy) return;
    const epoch = selectionEpoch.current;
    const saved = dirty || !draft.id ? await save() : null;
    if (epoch !== selectionEpoch.current || ((dirty || !draft.id) && !saved)) return;
    const profile = saved ? { ...saved, projectId: saved.projectId ?? "" } : draft;
    await related.runPreview(profile, query, maxChars);
  }

  return (
    <div className="cap-section ctx-section">
      <div className="cap-toolbar">
        <strong className="cap-card-title">{t("cap.ctx.listTitle")}</strong>
        <span className="cap-toolbar-spacer" />
        {dirty ? <span className="cap-muted">{t("cap.ctx.unsaved")}</span> : null}
      </div>

      <p className="cap-muted">{t("cap.ctx.profileUsageHint")}</p>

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
                <button type="button" className="btn sm primary" onClick={() => requestSelect(null)}>
                  {t("cap.ctx.new")}
                </button>
              }
            />
          ) : (
            <ProfileList
              t={t}
              profiles={profiles}
              projects={projects}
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
                    <button type="button" className="btn sm" disabled={busy || dirty} onClick={() => void duplicate()}>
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
                optionsLoading={optionsLoading}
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
                loading={preview.loading || busy}
                error={preview.error}
                query={query}
                maxChars={maxChars}
                projectName={projectName(draft.projectId || null)}
                onQueryChange={(value) => { related.clearPreview(); setQuery(value); }}
                onMaxCharsChange={(value) => { related.clearPreview(); setMaxChars(value); }}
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

      <TaskContextPanel t={t} active={active} projects={projects} profiles={profiles} />

      <p className="cap-muted ctx-agent-note">{t("cap.ctx.agentAccessNote")}</p>

      <ConfirmDialog
        open={active && discardTarget !== null}
        title={t("cap.ctx.discardTitle")}
        detail={t("cap.ctx.discardDetail")}
        busy={busy}
        confirmLabel={t("cap.ctx.discardTitle")}
        cancelLabel={t("common.cancel")}
        onConfirm={confirmDiscard}
        onCancel={() => setDiscardTarget(null)}
      />

      <ConfirmDialog
        open={active && deleteOpen}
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
