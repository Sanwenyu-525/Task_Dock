//! 剪贴板条目详情：完整正文/图片/文件、类型专属预览与操作、收藏、置顶、
//! 任务关联与 Agent 导出。
//!
//! 统一详情结构：标题 → 元信息 → 类型专属预览区 → 类型专属操作 → 通用操作。
//! 类型专属部分只换预览与就近操作，不另起一套页面骨架。
//!
//! 拆分说明：正文分区与状态/副作用已抽到同目录子文件——
//! - ClipboardItemDetail.MetaSection：标题行、元信息、采集环境；
//! - ClipboardItemDetail.OcrSection：图片文字识别面板；
//! - ClipboardItemDetail.UrlBlock / PathBlock / HtmlBlock / TextBlock：类型专属预览；
//! - ClipboardItemDetail.useItemDetail：条目取数、路径状态批量查询、OCR 取消等状态与副作用；
//! - ClipboardItemDetail.helpers：纯函数与共享类型。
//! 本文件只保留对外 Props、状态编排、动作分发与骨架渲染。

import { ArrowLeft, Copy, Link2, Pin, Star, Trash2 } from "lucide-react";
import {
  clipboardCopyItem,
  clipboardDeleteItems,
  clipboardItem,
  clipboardLinkTask,
  clipboardOcr,
  clipboardOpenLocalPath,
  clipboardOpenUrl,
  clipboardRevealLocalPath,
  clipboardRenameItem,
  clipboardToggleItem,
} from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { errorMessage } from "../../lib/errors";
import {
  clipSource,
  formatBytes,
  kindLabel,
  looksLikeCode,
  objectHint,
  urlDomain,
} from "../../lib/clipboardUi";
import { useUiStore } from "../../store/useUiStore";
import { useClipboardStore } from "../../store/useClipboardStore";
import AgentExportPanel from "./AgentExportPanel";
import ImageLightbox from "./ImageLightbox";
import { ClipboardLargeImage } from "./Media";
import TaskLinkBar from "./TaskLinkBar";
import WorkspaceLinkBar from "./WorkspaceLinkBar";
import ProjectLinkBar from "./ProjectLinkBar";
import type { AskConfirm, LinkTask } from "./types";
import {
  newOcrRequestId,
  ocrSearchKeyword,
  type PathState,
} from "./ClipboardItemDetail.helpers";
import { useItemDetail } from "./ClipboardItemDetail.useItemDetail";
import MetaSection from "./ClipboardItemDetail.MetaSection";
import OcrSection from "./ClipboardItemDetail.OcrSection";
import UrlBlock from "./ClipboardItemDetail.UrlBlock";
import PathBlock from "./ClipboardItemDetail.PathBlock";
import HtmlBlock from "./ClipboardItemDetail.HtmlBlock";
import TextBlock from "./ClipboardItemDetail.TextBlock";

export default function ClipboardItemDetail({
  itemId,
  linkTask,
  askConfirm,
  onBack,
  onChanged,
  onSearchHistory,
}: {
  itemId: string;
  linkTask: LinkTask;
  askConfirm: AskConfirm;
  onBack: () => void;
  onChanged: () => void;
  /** 在当前剪贴板历史里按关键词搜索；由列表容器提供，分组详情内没有搜索框时可缺省。 */
  onSearchHistory?: (query: string) => void;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const bumpLink = useUiStore((s) => s.bumpClipboardLink);
  const closeDrawer = useUiStore((s) => s.closeClipboard);
  const {
    item,
    setItem,
    htmlView,
    setHtmlView,
    codeView,
    setCodeView,
    lightbox,
    setLightbox,
    busy,
    setBusy,
    editingTitle,
    setEditingTitle,
    titleDraft,
    setTitleDraft,
    pathStates,
    pathCheckFailed,
    pathCheckBusy,
    ocr,
    setOcr,
    activeOcr,
  } = useItemDetail(itemId, onBack);

  async function reload() {
    try {
      setItem(await clipboardItem(itemId));
    } catch {
      // 删除后由调用方返回列表
    }
  }

  async function onCopy() {
    setBusy(true);
    try {
      const r = await clipboardCopyItem(itemId);
      const warn = r.warnings.length > 0 ? `；${r.warnings.join("；")}` : "";
      // 写入成功即成功；统计失败等降级项显示「部分成功」，不报告成复制失败
      const partial = r.warnings.length > 0 || r.stats_recorded === false;
      showToast(
        `已复制${partial ? "（部分成功）" : ""}（${r.mode.toUpperCase()}，${formatBytes(r.bytes)}）${warn}`,
        { kind: partial ? "info" : "success" },
      );
      await reload();
      // 复制只增加使用次数；列表就地更新，避免整表刷新导致分页与滚动位置变化。
      // 统计没落库时不能本地加次数。
      if (r.stats_recorded !== false) useClipboardStore.getState().bumpItemCopy(itemId);
    } catch (e) {
      showToast(`复制失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function onToggle(flag: "favorite" | "pinned") {
    try {
      const updated = await clipboardToggleItem(itemId, flag);
      setItem(updated);
      // 列表里的那一行也就地同步图标状态，不等整表刷新
      useClipboardStore.getState().patchItem(updated);
      showToast(
        flag === "favorite"
          ? updated.favorite ? "已收藏" : "已取消收藏，内容仍保留在历史中"
          : updated.pinned ? "已置顶，将排到列表前面" : "已取消置顶",
        { kind: "success" },
      );
      onChanged();
    } catch (e) {
      showToast(`更新收藏/置顶失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onRename() {
    try {
      const updated = await clipboardRenameItem(itemId, titleDraft);
      setItem(updated);
      // 列表就地更新标题，不整表刷新
      useClipboardStore.getState().renameItem(itemId, updated.title, updated.title_source);
      showToast(
        updated.title_source === "manual" ? "标题已更新" : "已恢复自动标题",
        { kind: "success" },
      );
      setEditingTitle(false);
    } catch (e) {
      showToast(`标题保存失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onLinkTask() {
    if (!linkTask) return;
    try {
      await clipboardLinkTask(linkTask.id, "item", itemId);
      bumpLink();
      showToast(`已关联到任务「${linkTask.title}」`, { kind: "success" });
      closeDrawer();
    } catch (e) {
      showToast(`关联失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  function onDelete() {
    if (!item) return;
    const hint = objectHint(item);
    askConfirm({
      title: "删除这条剪贴板历史？",
      detail: "将同时从所属分组和任务关联中移除；文件条目不会删除磁盘上的原始文件。",
      confirmLabel: "删除",
      danger: true,
      run: async () => {
        const r = await clipboardDeleteItems([itemId]);
        if (r.deleted <= 0) {
          // 后端什么都没删掉：如实说明，不报成功
          showToast("这条内容已经不存在，列表已刷新", { kind: "warning" });
        } else {
          showToast(`已删除「${hint}」`, { kind: "success" });
          // 详情页没有离场动画，但必须立刻把这一行从本地视图摘掉，
          // 否则返回列表后到刷新落地前会短暂看到已经删掉的内容。
          useClipboardStore.getState().endExit([itemId]);
        }
        onChanged();
        onBack();
      },
    });
  }

  async function onOpenUrl() {
    if (!item) return;
    try {
      await clipboardOpenUrl(item.id);
      showToast("已交给系统默认浏览器打开", { kind: "success" });
    } catch (e) {
      showToast(`打开失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onOpenFile(path: string) {
    try {
      await clipboardOpenLocalPath(path);
      showToast("已交给系统关联程序打开", { kind: "success" });
    } catch (e) {
      showToast(`打开失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onRevealFile(path: string) {
    try {
      await clipboardRevealLocalPath(path);
      showToast("已在资源管理器中定位", { kind: "success" });
    } catch (e) {
      showToast(`定位失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  // ── 图片文字识别（按需执行，同一详情内展示） ──

  async function onExtractText() {
    if (!item || ocr.kind === "running") return;
    const rid = newOcrRequestId();
    const target = item.id;
    activeOcr.current = rid;
    setOcr({ kind: "running" });
    try {
      const report = await clipboardOcr(target, rid);
      // 已切换条目或已离开详情：旧请求的结果一律丢弃，不覆盖新条目的面板。
      if (activeOcr.current !== rid) return;
      activeOcr.current = null;
      switch (report.status) {
        case "ok":
        case "empty":
          setOcr({ kind: "result", report });
          break;
        case "unavailable":
          setOcr({
            kind: "notice",
            tone: "unavailable",
            message: report.reason || "本机无法使用 Windows 本地文字识别",
          });
          break;
        case "busy":
          // 不排队、不自动重试：明确告诉用户另一张图正在识别，按钮立即恢复。
          setOcr({ kind: "idle" });
          showToast(report.reason || "另一张图片正在识别，请稍后重试", { kind: "warning" });
          break;
        case "cancelled":
          setOcr({ kind: "idle" });
          break;
        case "too_large":
          // 不是「没有识别到文字」：明确提示图片超出识别预算并建议截取局部。
          setOcr({
            kind: "notice",
            tone: "error",
            message: report.reason || "图片过大，请截取需要的局部后再识别",
          });
          break;
        default:
          setOcr({
            kind: "notice",
            tone: "error",
            message: report.reason || "识别失败，请稍后重试",
          });
          break;
      }
    } catch (e) {
      if (activeOcr.current !== rid) return;
      activeOcr.current = null;
      setOcr({ kind: "notice", tone: "error", message: errorMessage(e) });
    }
  }

  async function onCopyOcrText(text: string) {
    const ok = await copyText(text);
    showToast(ok ? "识别文字已复制" : "复制失败", { kind: ok ? "success" : "error" });
  }

  function onSearchOcrText(text: string) {
    if (!onSearchHistory) return;
    const keyword = ocrSearchKeyword(text);
    if (!keyword) return;
    onSearchHistory(keyword);
    showToast(`已用「${keyword}」搜索历史`, { kind: "info" });
  }

  /** 只有用户主动点击才会写入标题；识别完成绝不自动覆盖，包括手动标题。 */
  async function onUseOcrTitle(title: string) {
    try {
      const updated = await clipboardRenameItem(itemId, title);
      setItem(updated);
      useClipboardStore.getState().renameItem(itemId, updated.title, updated.title_source);
      showToast("已将识别文字设为标题", { kind: "success" });
    } catch (e) {
      showToast(`标题保存失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onCopyRichText() {
    if (!item) return;
    setBusy(true);
    try {
      const r = await clipboardCopyItem(item.id);
      const warn = r.warnings.length > 0 ? `；${r.warnings.join("；")}` : "";
      const partial = r.warnings.length > 0 || r.stats_recorded === false;
      // 写入成功即成功；统计失败只降级为「部分成功」，不报复制失败
      showToast(`已复制富文本${partial ? "（部分成功）" : ""}（${formatBytes(r.bytes)}）${warn}`, {
        kind: partial ? "info" : "success",
      });
      if (r.stats_recorded !== false) useClipboardStore.getState().bumpItemCopy(item.id);
    } catch (e) {
      showToast(`复制失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (!item) {
    return (
      <div className="clip-detail">
        <div className="clip-detail-head">
          <button className="icon-btn sm" onClick={onBack} data-tip="返回" aria-label="返回列表">
            <ArrowLeft size={13} />
          </button>
          <span>条目详情</span>
        </div>
        <div className="clip-loading">正在读取完整内容…</div>
      </div>
    );
  }

  const isUrl = item.kind === "url";
  const domain = isUrl ? urlDomain(item.text) : "";
  // 来源是三个展示位置共用的结构（应用名 / 窗口标题 / 识别方式），不在这里另写一套格式化
  const src = clipSource(item);
  const files = item.file_paths;
  const isCode = codeView ?? (item.kind === "text" && looksLikeCode(item.text));

  /** 行内按钮、顶部按钮、状态徽标共用同一判定，不允许两套口径。 */
  const pathStateOf = (p: string): PathState =>
    pathCheckFailed ? "unknown" : (pathStates[p] ?? "checking");

  return (
    <div className="clip-detail">
      <div className="clip-detail-head">
        <button className="icon-btn sm" onClick={onBack} data-tip="返回" aria-label="返回列表">
          <ArrowLeft size={13} />
        </button>
        <span>
          {kindLabel(item.kind)} · {formatBytes(item.byte_size)}
        </span>
        <div className="clip-detail-actions">
          {linkTask && (
            <button className="btn sm primary" onClick={onLinkTask}>
              <Link2 size={11} /> 关联到当前任务
            </button>
          )}
          <button className="icon-btn sm" data-tip="复制" aria-label="复制" onClick={onCopy} disabled={busy}>
            <Copy size={12} />
          </button>
          <button
            className={`icon-btn sm ${item.pinned ? "active" : ""}`}
            data-tip={item.pinned ? "取消置顶" : "置顶"}
            aria-label={item.pinned ? "取消置顶" : "置顶"}
            aria-pressed={item.pinned}
            onClick={() => onToggle("pinned")}
          >
            <Pin size={12} />
          </button>
          <button
            className={`icon-btn sm ${item.favorite ? "active" : ""}`}
            data-tip={item.favorite ? "取消收藏" : "收藏"}
            aria-label={item.favorite ? "取消收藏" : "收藏"}
            aria-pressed={item.favorite}
            onClick={() => onToggle("favorite")}
          >
            <Star size={12} />
          </button>
          <button className="icon-btn sm danger-ghost" data-tip="删除" aria-label="删除" onClick={onDelete}>
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* 条目详情修饰类：页面态宽屏下「采集环境」右栏化（见 clipboard-page.css） */}
      <div className="clip-detail-body clip-detail-item-body">
        <MetaSection
          item={item}
          src={src}
          editingTitle={editingTitle}
          titleDraft={titleDraft}
          onTitleDraftChange={setTitleDraft}
          onSaveTitle={onRename}
          onStartEdit={() => {
            setTitleDraft(item.title);
            setEditingTitle(true);
          }}
          onCancelEdit={() => setEditingTitle(false)}
        />

        {/* ── 类型专属预览区 ── */}

        {item.kind === "image" && (
          <div className="clip-image-wrap">
            <ClipboardLargeImage itemId={item.id} onOpen={() => setLightbox(true)} />
            <div className="clip-hint">点击图片进入大图预览，支持缩放与拖拽。</div>
          </div>
        )}

        {/* 图片详情内就地提取文字：按需执行，结果不弹新窗口，加载与结果使用同一高度区域。 */}
        {item.kind === "image" && (
          <OcrSection
            ocr={ocr}
            onExtractText={onExtractText}
            onCopyOcrText={onCopyOcrText}
            onSearchOcrText={onSearchOcrText}
            onUseOcrTitle={onUseOcrTitle}
            onSearchHistory={onSearchHistory}
          />
        )}

        {isUrl && <UrlBlock item={item} domain={domain} onOpenUrl={onOpenUrl} />}

        {files.length > 0 && (
          <PathBlock
            files={files}
            pathStateOf={pathStateOf}
            pathCheckFailed={pathCheckFailed}
            pathCheckBusy={pathCheckBusy}
            onOpenFile={onOpenFile}
            onRevealFile={onRevealFile}
          />
        )}

        {item.html && (
          <HtmlBlock
            item={item}
            htmlView={htmlView}
            onHtmlViewChange={setHtmlView}
            busy={busy}
            onCopyRichText={onCopyRichText}
          />
        )}

        {item.text && !isUrl && (
          <TextBlock item={item} isCode={isCode} onCodeViewChange={setCodeView} />
        )}

        {!item.text && item.file_paths.length === 0 && item.kind !== "image" && (
          <div className="clip-hint">该条目没有可展示的正文（内容可能已被清理）。</div>
        )}

        <TaskLinkBar targetType="item" targetId={item.id} />
        <WorkspaceLinkBar targetType="item" targetId={item.id} />
        <ProjectLinkBar targetType="item" targetId={item.id} />
        <AgentExportPanel targetType="item" targetId={item.id} taskId={linkTask?.id ?? null} />
      </div>

      {lightbox && <ImageLightbox
          item={item}
          askConfirm={askConfirm}
          onClose={() => setLightbox(false)}
        />}
    </div>
  );
}
