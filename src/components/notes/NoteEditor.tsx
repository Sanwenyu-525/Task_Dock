//! 单条笔记编辑器：标题 / 正文 / 保存状态 / 置顶收藏 / 模板 / 关联 / 删除。
//!
//! 保存状态四态（编辑中 / 保存中 / 已保存 / 保存失败）由 store 驱动；
//! 本组件只负责展示与触发，不直接调用 IPC。
//! 所有可见文案走 `notes.*` 词条，数字与时间用本地化格式化，不硬编码中文。

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertCircle, Check, Eye, FileText, Folder, Link2, Link2Off, Monitor, Pencil, Pin, RefreshCw, Save, Star, Tag, Trash2, Undo2 } from "lucide-react";
import Spinner from "../ui/Spinner";

import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import { formatLocalizedNumber, formatLocalizedRelative } from "../../i18n/format";
import { Select, type SelectOption } from "../ui";
import { useUiStore } from "../../store/useUiStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { errorMessage } from "../../lib/errors";
import { openExternalUrl } from "../../lib/externalLinks";
import MarkdownView from "../files/preview/FileMarkdownView";
import { parseMarkdown } from "../files/preview/markdownParse";
import "../files/preview/preview.css";
import {
  useNotesStore,
  type NoteCaptureSource,
  type NoteShelfLink,
  type SaveState,
} from "../../store/useNotesStore";
import NoteShelfLinkDialog from "./NoteShelfLinkDialog";
import { NovelCandidateDialog } from "../../workbench/creative/novel/NovelCandidateDialog";

const MAX_TITLE = 200;
const MAX_CONTENT = 200_000;
const MAX_TAGS = 20;
/** 阅读态搜索定位：笔记编辑器不使用文件预览的命中渲染，传稳定空数组。 */
const NO_MATCHES: [] = [];
const NO_ACTIVE_MATCH = -1;

type BodyMode = "edit" | "preview";

/** 弱引用失效：条目行被清理（state=missing）或文件实体已缺失。 */
function shelfLinkInvalid(link: NoteShelfLink): boolean {
  return link.state === "missing" || link.exists_state === "missing";
}

function SaveIndicator({ state, text }: { state: SaveState; text: string }) {
  const icon =
    state === "saving" ? (
      <Spinner size={12} aria-hidden="true" />
    ) : state === "saved" ? (
      <Check size={12} aria-hidden="true" />
    ) : state === "failed" ? (
      <AlertCircle size={12} aria-hidden="true" />
    ) : (
      <Save size={12} aria-hidden="true" />
    );
  return (
    <span className={`notes-save-state is-${state}`} role="status" aria-live="polite">
      {icon}
      {text}
    </span>
  );
}

export default function NoteEditor() {
  const { t } = useLocale();
  const active = useNotesStore((s) => s.active);
  const draft = useNotesStore((s) => s.draft);
  const saveState = useNotesStore((s) => s.saveState);
  const saveError = useNotesStore((s) => s.saveError);
  const savedAt = useNotesStore((s) => s.savedAt);
  const conflict = useNotesStore((s) => s.conflict);
  const restored = useNotesStore((s) => s.restored);
  const localDraftOffer = useNotesStore((s) => s.localDraftOffer);
  const templates = useNotesStore((s) => s.templates);
  const linkOptions = useNotesStore((s) => s.linkOptions);
  const linkOptionsLoading = useNotesStore((s) => s.linkOptionsLoading);
  const categories = useNotesStore((s) => s.categories);
  const allTags = useNotesStore((s) => s.tags) ?? [];
  const captureSources = useNotesStore((s) => s.captureSources) ?? [];
  const setActiveCategory = useNotesStore((s) => s.setActiveCategory);
  const setActiveTags = useNotesStore((s) => s.setActiveTags);
  const loadShelfLinks = useNotesStore((s) => s.loadShelfLinks);
  const loadCaptureSources = useNotesStore((s) => s.loadCaptureSources);
  const linkShelf = useNotesStore((s) => s.linkShelf);
  const unlinkShelf = useNotesStore((s) => s.unlinkShelf);

  const updateDraft = useNotesStore((s) => s.updateDraft);
  const flushSave = useNotesStore((s) => s.flushSave);
  const retrySave = useNotesStore((s) => s.retrySave);
  const reloadFromServer = useNotesStore((s) => s.reloadFromServer);
  const togglePin = useNotesStore((s) => s.togglePin);
  const toggleFavorite = useNotesStore((s) => s.toggleFavorite);
  const linkTask = useNotesStore((s) => s.linkTask);
  const linkWorkspace = useNotesStore((s) => s.linkWorkspace);
  const applyTemplate = useNotesStore((s) => s.applyTemplate);
  const restoreOfferedDraft = useNotesStore((s) => s.restoreOfferedDraft);
  const discardOfferedDraft = useNotesStore((s) => s.discardOfferedDraft);
  const remove = useNotesStore((s) => s.remove);
  const showToast = useUiStore((s) => s.showToast);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [bodyMode, setBodyMode] = useState<BodyMode>("edit");
  const [tagDraft, setTagDraft] = useState("");
  const [shelfLinks, setShelfLinks] = useState<NoteShelfLink[]>([]);
  const [shelfLinkOpen, setShelfLinkOpen] = useState(false);
  const [candidateId, setCandidateId] = useState<string | null>(null);

  /** 标记/关联类写入失败必须反馈，不能被空 catch 吞掉。 */
  const reportActionFailure = (label: string) => (e: unknown) =>
    showToast(`${label}：${errorMessage(e)}`, { kind: "error" });

  useEffect(() => {
    setConfirmDelete(false);
    setBodyMode("edit");
    setTagDraft("");
    setShelfLinkOpen(false);
  }, [active?.id]);

  useEffect(() => {
    if (!active?.id) {
      setShelfLinks([]);
      return;
    }
    let alive = true;
    void loadShelfLinks(active.id)
      .then((links) => {
        if (alive) setShelfLinks(links);
      })
      .catch(() => {
        if (alive) setShelfLinks([]);
      });
    return () => {
      alive = false;
    };
  }, [active?.id, loadShelfLinks]);

  useEffect(() => {
    if (!active?.id) return;
    void loadCaptureSources?.(active.id);
  }, [active?.id, loadCaptureSources]);

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = setTimeout(() => setConfirmDelete(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmDelete]);

  const markdownDoc = useMemo(
    () => (bodyMode === "preview" ? parseMarkdown(draft?.content ?? "") : null),
    [bodyMode, draft?.content],
  );

  // 安全渲染：解析器已把非 http/https/mailto 链接降级为不可点文本；
  // 这里再只放行 http/https，绝不让 WebView 自身导航。
  const openLink = useCallback(
    (href: string) => {
      if (!/^https?:\/\//i.test(href)) {
        showToast(t("fw.preview.md.linkBlocked"), { kind: "error" });
        return;
      }
      void openExternalUrl(href).catch((cause) =>
        showToast(errorMessage(cause), { kind: "error" }),
      );
    },
    [showToast, t],
  );

  const openSourceCapture = async (captureId: string) => {
    if (!captureId) return;
    try {
      // 切页前先冲刷当前笔记：自动保存仍在后台按既有队列执行，这里只避免
      // 带着未落盘内容离开；revision 冲突未解决时不跳走，防止用户丢失处理入口。
      await useNotesStore.getState().flushSave();
      const notes = useNotesStore.getState();
      if (notes.saveState === "failed" && notes.conflict) {
        showToast(t("notes.save.failedConflict"), { kind: "warning" });
        return;
      }
      // 只下发一次性定位意图：筛选复位、首屏等待、越页补齐、选中与高亮都由
      // CaptureInboxPanel 统一消费。这里不再直接 ensureItem/setTab，避免：
      // - 与收集箱首屏 load 竞争，locateItem 被旧 load 清掉；
      // - 已处理/已转任务记录被当前筛选挡住；
      // - ensureItem 失败产生未处理的 Promise rejection。
      const ui = useUiStore.getState();
      ui.setTab("inbox");
      ui.setCollectionSub("inbox");
      useGlobalSearchStore.getState().requestLocate({
        category: "capture",
        id: captureId,
        kind: "capture",
        parentId: null,
        keyword: "",
      });
    } catch (error) {
      // flushSave 自身已把保存失败写入 store；这里补一条明确反馈，
      // 绝不让异步失败变成 unhandled rejection。
      showToast(errorMessage(error), { kind: "error" });
    }
  };

  const sourceKindLabel = (kind: string | null) => {
    if (!kind) return "";
    const key = `inbox.kind.${kind}` as MessageKey;
    const resolved = t(key);
    return resolved === key ? kind : resolved;
  };

  if (!active || !draft) return null;

  const savedLabel = savedAt ? formatLocalizedRelative(savedAt) : "";
  const statusText =
    saveState === "saving"
      ? t("notes.save.saving")
      : saveState === "failed"
        ? conflict
          ? t("notes.save.failedConflict")
          : t("notes.save.failed", { error: saveError ?? t("notes.unknownError") })
        : saveState === "editing"
          ? t("notes.save.editing")
          : savedLabel
            ? t("notes.save.savedWithTime", { time: savedLabel })
            : t("notes.save.saved");

  const contentChars = draft.content.length;
  const contentTooLong = contentChars > MAX_CONTENT;
  // 上限只在接近时提醒；平时只报字数，不把 200,000 的实现上限常驻在界面上。
  const showCharLimit = contentChars >= MAX_CONTENT * 0.9;
  const localizeCount = (value: number) => formatLocalizedNumber(value);

  const taskOptions: SelectOption<string>[] = [
    { value: "", label: t("notes.link.noneTask") },
    ...linkOptions.tasks.map((task) => ({
      value: task.id,
      label: task.title || t("notes.link.unnamedTask"),
    })),
  ];
  const workspaceOptions: SelectOption<string>[] = [
    { value: "", label: t("notes.link.noneWorkspace") },
    ...linkOptions.workspaces.map((item) => ({
      value: item.id,
      label: item.name || t("notes.link.unnamedWorkspace"),
    })),
  ];
  const templateOptions: SelectOption<string>[] = templates.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const categoryOptions: SelectOption<string>[] = [
    { value: "", label: t("notes.category.placeholder") },
    ...categories.map((category) => ({
      value: category.id,
      label: category.name,
    })),
  ];
  const activeTags = active?.tags ?? [];

  const tagSuggestions = useMemo(() => {
    const query = tagDraft.trim().toLowerCase();
    return allTags
      .map((item) => item.tag)
      .filter(
        (name) => !activeTags.some((tag) => tag.toLowerCase() === name.toLowerCase()),
      )
      .filter((name) => query === "" || name.toLowerCase().includes(query))
      .slice(0, 8);
  }, [allTags, activeTags, tagDraft]);

  const sourceTitle = (source: NoteCaptureSource) => {
    const relation =
      source.relation_kind === "appended"
        ? t("notes.source.appended")
        : t("notes.source.convertedFrom");
    const parts = [sourceKindLabel(source.kind), source.preview].filter(Boolean);
    return parts.length > 0 ? `${relation} · ${parts.join(" · ")}` : relation;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void flushSave();
    }
  };

  const onDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    try {
      await remove(active.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useNotesStore.setState({ saveError: message, saveState: "failed" });
    }
  };

  const commitTag = () => {
    const next = tagDraft.trim();
    if (!next) return;
    const exists = activeTags.some((tag) => tag.toLowerCase() === next.toLowerCase());
    if (exists) {
      setTagDraft("");
      return;
    }
    void setActiveTags([...activeTags, next])
      .then(() => setTagDraft(""))
      .catch(reportActionFailure(t("notes.tag.addFailed")));
  };

  const removeTag = (tag: string) => {
    void setActiveTags(activeTags.filter((item) => item !== tag)).catch(
      reportActionFailure(t("notes.tag.removeFailed")),
    );
  };

  const openShelfItem = async (link: NoteShelfLink) => {
    if (shelfLinkInvalid(link)) {
      showToast(t("notes.shelf.missingTip"), { kind: "warning" });
      return;
    }
    try {
      await useNotesStore.getState().flushSave();
      useUiStore.getState().setTab("shelf");
      useGlobalSearchStore.getState().requestLocate({
        category: "shelf",
        id: link.shelf_item_id,
        kind: "shelf",
        parentId: null,
        keyword: "",
      });
    } catch (error) {
      showToast(errorMessage(error), { kind: "error" });
    }
  };

  const removeShelfLink = (link: NoteShelfLink) => {
    void unlinkShelf(link.shelf_item_id)
      .then(() => setShelfLinks((current) => current.filter((item) => item.shelf_item_id !== link.shelf_item_id)))
      .catch(reportActionFailure(t("notes.shelf.removeAria")));
  };

  return (
    <div className="notes-editor" onKeyDown={onKeyDown}>
      <header className="notes-editor-head">
        <input
          className="notes-title-input"
          value={draft.title}
          maxLength={MAX_TITLE}
          placeholder={t("notes.untitled")}
          aria-label={t("notes.editor.titleAria")}
          onChange={(e) => updateDraft({ title: e.target.value })}
        />
        <div className="notes-editor-actions">
          <button
            type="button"
            className={`icon-btn sm ${active.pinned ? "active" : ""}`}
            data-tip={active.pinned ? t("notes.editor.unpin") : t("notes.editor.pin")}
            aria-label={active.pinned ? t("notes.editor.unpin") : t("notes.editor.pin")}
            aria-pressed={active.pinned}
            onClick={() =>
              void togglePin().catch(reportActionFailure(t("notes.editor.pin")))
            }
          >
            <Pin size={14} />
          </button>
          <button
            type="button"
            className={`icon-btn sm ${active.favorite ? "active" : ""}`}
            data-tip={
              active.favorite ? t("notes.editor.unfavorite") : t("notes.editor.favorite")
            }
            aria-label={
              active.favorite ? t("notes.editor.unfavorite") : t("notes.editor.favorite")
            }
            aria-pressed={active.favorite}
            onClick={() =>
              void toggleFavorite().catch(reportActionFailure(t("notes.editor.favorite")))
            }
          >
            <Star size={14} />
          </button>
          <Select
            value=""
            options={templateOptions}
            onChange={(id) => { void applyTemplate(id).catch(reportActionFailure(t("notes.tag.addFailed"))); }}
            placeholder={t("notes.editor.templatePlaceholder")}
            ariaLabel={t("notes.editor.templateAria")}
            size="sm"
            disabled={templateOptions.length === 0}
            triggerClassName="notes-template-select"
          />
          <button
            type="button"
            className={`icon-btn sm notes-danger ${confirmDelete ? "is-confirming" : ""}`}
            data-tip={confirmDelete ? t("notes.editor.deleteAgain") : t("notes.editor.delete")}
            aria-label={
              confirmDelete ? t("notes.editor.confirmDelete") : t("notes.editor.delete")
            }
            onClick={() => void onDelete()}
          >
            {confirmDelete ? (
              <span className="notes-confirm-text">{t("notes.editor.confirm")}</span>
            ) : (
              <Trash2 size={14} />
            )}
          </button>
        </div>
      </header>

      <div className="notes-meta-row">
        <SaveIndicator state={saveState} text={statusText} />
        {activeTags.includes("小说灵感") && <button type="button" className="btn sm"
          disabled={saveState === "failed" || !!conflict}
          onClick={async () => {
            try {
              await flushSave();
              const current = useNotesStore.getState();
              if (current.activeId === active.id && current.saveState === "saved") setCandidateId(active.id);
            } catch (e) { showToast(errorMessage(e), { kind: "error" }); }
          }}>{t("notes.novelCandidate")}</button>}
        {candidateId === active.id && <NovelCandidateDialog key={active.id} noteId={active.id}
          title={active.title} original={active.content} onClose={() => setCandidateId(null)} />}
        {active.source_capture_id && captureSources.length === 0 && (
          <button
            type="button"
            className="btn sm notes-source-link"
            data-tip={t("cap.doc.source.capture")}
            onClick={() => void openSourceCapture(active.source_capture_id!)}
          >
            <FileText size={12} aria-hidden="true" />
            {t("cap.doc.source.capture")}
          </button>
        )}
        {saveState === "failed" &&
          (conflict ? (
            <>
              <button
                type="button"
                className="btn sm notes-retry-btn notes-danger"
                data-tip={t("notes.save.overwriteTip")}
                onClick={() => void retrySave(true)}
              >
                <Undo2 size={12} /> {t("notes.save.overwrite")}
              </button>
              <button
                type="button"
                className="btn sm notes-retry-btn"
                data-tip={t("notes.save.discardLocalTip")}
                onClick={() => void reloadFromServer()}
              >
                <RefreshCw size={12} /> {t("notes.save.discardLocal")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn sm notes-retry-btn"
              onClick={() => void retrySave(false)}
            >
              {t("notes.save.retry")}
            </button>
          ))}
        <div className="notes-meta-end">
          <span className="notes-char-count" aria-hidden="true">
            {showCharLimit
              ? t("notes.save.charCountOfMax", {
                  count: localizeCount(contentChars),
                  max: localizeCount(MAX_CONTENT),
                })
              : t("notes.save.charCount", { count: localizeCount(contentChars) })}
          </span>
          <div
            className="seg-group subtle notes-body-mode"
            role="tablist"
            aria-label={t("notes.bodyMode.aria")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={bodyMode === "edit"}
              className={`seg-btn ${bodyMode === "edit" ? "active" : ""}`}
              onClick={() => setBodyMode("edit")}
            >
              <Pencil size={12} aria-hidden="true" /> {t("notes.bodyMode.edit")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={bodyMode === "preview"}
              className={`seg-btn ${bodyMode === "preview" ? "active" : ""}`}
              onClick={() => setBodyMode("preview")}
            >
              <Eye size={12} aria-hidden="true" /> {t("fw.preview.md.reading")}
            </button>
          </div>
        </div>
      </div>

      {restored && (
        <div className="notes-restored" role="status">
          {t("notes.restored")}
        </div>
      )}

      {localDraftOffer && (
        <div className="notes-restored notes-draft-offer" role="status">
          <span>{t("notes.restored")}</span>
          <button type="button" className="btn sm" onClick={restoreOfferedDraft}>
            <Undo2 size={12} aria-hidden="true" />
            {t("notes.save.overwrite")}
          </button>
          <button
            type="button"
            className="btn sm notes-danger"
            onClick={discardOfferedDraft}
          >
            {t("notes.save.discardLocal")}
          </button>
        </div>
      )}

      {contentTooLong && (
        <div className="notes-error" role="alert">
          {t("notes.save.tooLong", { max: localizeCount(MAX_CONTENT) })}
        </div>
      )}

      <div className="notes-props">
        <div className="notes-prop-row">
          <div className="notes-prop-field">
            <span className="notes-tags-label">
              <Folder size={12} aria-hidden="true" /> {t("notes.category.label")}
            </span>
            <Select
              value={active.category_id ?? ""}
              options={categoryOptions}
              onChange={(id) =>
                void setActiveCategory(id || null).catch(
                  reportActionFailure(t("notes.category.saveFailed")),
                )
              }
              placeholder={t("notes.category.placeholder")}
              ariaLabel={t("notes.category.aria")}
              size="sm"
              className="notes-prop-select notes-category-select"
            />
          </div>
          <div className="notes-prop-field notes-tags-field">
            <span className="notes-tags-label">
              <Tag size={12} aria-hidden="true" />
              {t("notes.tag.label")}
            </span>
            <div className="notes-tags-wrap">
              <div className="notes-tags-editor">
                {activeTags.map((tag) => (
                  <span key={tag} className="notes-tag-editable">
                    {tag}
                    <button
                      type="button"
                      aria-label={t("notes.tag.removeAria", { tag })}
                      onClick={() => removeTag(tag)}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  className="notes-tag-input input-embedded"
                  value={tagDraft}
                  maxLength={32}
                  placeholder={
                    activeTags.length >= MAX_TAGS
                      ? t("notes.tag.maxed")
                      : t("notes.tag.inputPlaceholder")
                  }
                  disabled={activeTags.length >= MAX_TAGS}
                  aria-label={t("notes.tag.addAria")}
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === ",") {
                      event.preventDefault();
                      commitTag();
                    }
                  }}
                  onBlur={commitTag}
                />
              </div>
              {tagSuggestions.length > 0 && tagDraft.trim() && (
                <div className="notes-tag-suggestions" aria-label={t("notes.tag.suggestAria")}>
                  {tagSuggestions.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className="notes-tag-chip"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        void setActiveTags([...activeTags, name])
                          .then(() => setTagDraft(""))
                          .catch(reportActionFailure(t("notes.tag.addFailed")));
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="notes-prop-row">
          <div className="notes-prop-field">
            <span className="notes-tags-label">
              <Link2 size={12} aria-hidden="true" /> {t("notes.link.task")}
            </span>
            <Select
              value={active.task_id ?? ""}
              options={taskOptions}
              onChange={(id) =>
                void linkTask(id || null).catch(reportActionFailure(t("notes.link.task")))
              }
              placeholder={
                linkOptionsLoading ? t("notes.loading") : t("notes.link.noneTask")
              }
              ariaLabel={t("notes.link.task")}
              size="sm"
              disabled={linkOptionsLoading}
              className="notes-prop-select notes-task-select"
            />
          </div>
          <div className="notes-prop-field">
            <span className="notes-tags-label">
              <Monitor size={12} aria-hidden="true" /> {t("notes.link.workspace")}
            </span>
            <Select
              value={active.workspace_id ?? ""}
              options={workspaceOptions}
              onChange={(id) =>
                void linkWorkspace(id || null).catch(
                  reportActionFailure(t("notes.link.workspaceAria")),
                )
              }
              placeholder={
                linkOptionsLoading ? t("notes.loading") : t("notes.link.noneWorkspace")
              }
              ariaLabel={t("notes.link.workspaceAria")}
              size="sm"
              disabled={linkOptionsLoading}
              className="notes-prop-select notes-workspace-select"
            />
          </div>
          <button
            type="button"
            className="btn sm notes-shelf-link-add"
            onClick={() => setShelfLinkOpen(true)}
          >
            <Link2 size={11} aria-hidden="true" /> {t("notes.shelf.label")}
          </button>
        </div>
      </div>

      {captureSources.length > 0 && (
        <div className="notes-shelf-links">
          <span className="notes-tags-label">{t("notes.source.title")}</span>
          <div className="notes-shelf-link-chips">
            {captureSources.map((source) => (
              <span
                key={source.capture_id}
                className={`notes-shelf-link-chip${source.exists ? "" : " is-missing"}`}
              >
                <button
                  type="button"
                  className="notes-shelf-link-open"
                  disabled={!source.exists}
                  data-tip={
                    source.exists ? t("notes.source.locateTip") : t("notes.source.missingTip")
                  }
                  onClick={() => void openSourceCapture(source.capture_id)}
                >
                  {sourceTitle(source)}
                  {source.exists ? "" : ` · ${t("notes.source.missing")}`}
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {shelfLinks.length > 0 && (
        <div className="notes-shelf-links notes-shelf-chips-row" aria-label={t("notes.shelf.label")}>
          <div className="notes-shelf-link-chips">
            {shelfLinks.map((link) => {
              const invalid = shelfLinkInvalid(link);
              return (
              <span
                key={link.shelf_item_id}
                className={`notes-shelf-link-chip${invalid ? " is-missing" : ""}`}
              >
                <button
                  type="button"
                  className="notes-shelf-link-open"
                  data-tip={invalid ? t("notes.shelf.missingTip") : t("notes.shelf.locateTip")}
                  onClick={() => void openShelfItem(link)}
                >
                  {link.display_name || link.shelf_item_id}
                  {link.group_name ? ` · ${link.group_name}` : ""}
                  {invalid ? ` · ${t("notes.shelf.missing")}` : ""}
                </button>
                <button
                  type="button"
                  className="notes-shelf-link-remove"
                  aria-label={t("notes.shelf.removeAria")}
                  onClick={() => removeShelfLink(link)}
                >
                  {invalid ? <Link2Off size={11} /> : "×"}
                </button>
              </span>
              );
            })}
          </div>
        </div>
      )}

      <div className="notes-body">
        {bodyMode === "edit" ? (
          <textarea
            className="notes-content-input"
            value={draft.content}
            placeholder={t("notes.contentPlaceholder")}
            aria-label={t("notes.contentAria")}
            spellCheck={false}
            onChange={(e) => updateDraft({ content: e.target.value })}
          />
        ) : (
          <div className="notes-markdown" aria-live="polite">
            {markdownDoc && (
              <MarkdownView
                blocks={markdownDoc.blocks}
                matches={NO_MATCHES}
                activeMatch={NO_ACTIVE_MATCH}
                onOpenLink={openLink}
              />
            )}
            {markdownDoc?.truncated && (
              <p className="notes-markdown-hint">{t("fw.preview.md.truncated")}</p>
            )}
          </div>
        )}
      </div>

      <NoteShelfLinkDialog
        open={shelfLinkOpen}
        onClose={() => setShelfLinkOpen(false)}
        onConfirm={async (shelfItemIds) => {
          const failures: string[] = [];
          for (const shelfItemId of shelfItemIds) {
            try {
              await linkShelf(shelfItemId);
            } catch (err) {
              failures.push(err instanceof Error ? err.message : String(err));
            }
          }
          setShelfLinks(await loadShelfLinks(active.id));
          if (failures.length > 0) {
            useNotesStore.setState({ saveError: failures[0], saveState: "failed" });
          }
        }}
      />
    </div>
  );
}
