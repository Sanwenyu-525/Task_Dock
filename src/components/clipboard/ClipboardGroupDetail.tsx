//! 分组详情：顺序、重命名、结束收集、整组复制与粘贴为主操作；
//! 拆分、上移/下移等整理类高级操作收进「整理与拆分」模式，默认不占每条的主区域。
//!
//! 拆分说明：本文件只保留状态与编排骨架（分组数据获取、选择与动作分发、对外 Props）；
//! 头部、元信息与主操作、成员列表、拆分选择条、底部关联/危险区分别拆到同目录
//! ClipboardGroupDetail.Header / .MetaActions / .MemberList / .SplitBar / .FooterPanel，
//! 网格缩略图卡片拆到 .ShotThumb，离场/FLIP 布局副作用拆到 .useRowExitLayout，纯计算拆到 .compute。

import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  clipboardCloseGroup,
  clipboardCopyGroupFiles,
  clipboardCopyGroupRich,
  clipboardDeleteGroup,
  clipboardGroup,
  clipboardLinkTask,
  clipboardMoveGroupItem,
  clipboardRemoveGroupItem,
  clipboardRenameGroup,
  clipboardSplitGroup,
  clipboardToggleGroup,
  type ClipboardGroup,
  type ClipboardItem,
  type CopyReport,
} from "../../lib/bridge";
import { copyPreflight, groupDeleteFeedback, objectHint } from "../../lib/clipboardUi";
import { errorMessage } from "../../lib/errors";
import { EXIT_MS, prefersReducedMotion } from "../../lib/motion";
import { useClipboardStore } from "../../store/useClipboardStore";
import { useUiStore } from "../../store/useUiStore";
import ClipboardItemDetail from "./ClipboardItemDetail";
import ImageLightbox from "./ImageLightbox";
import PastePanel from "./PastePanel";
import type { AskConfirm, LinkTask } from "./types";
import ClipboardGroupDetailHeader from "./ClipboardGroupDetail.Header";
import ClipboardGroupMetaActions from "./ClipboardGroupDetail.MetaActions";
import ClipboardGroupMemberList from "./ClipboardGroupDetail.MemberList";
import ClipboardGroupSplitBar from "./ClipboardGroupDetail.SplitBar";
import ClipboardGroupFooterPanel from "./ClipboardGroupDetail.FooterPanel";
import { useRowExitLayout } from "./ClipboardGroupDetail.useRowExitLayout";
import {
  copyReportMessage,
  findRowAnchor,
  imageRows,
  isImageGrid,
  mergeRows,
  type ExitRow,
} from "./ClipboardGroupDetail.compute";

export default function ClipboardGroupDetail({
  groupId,
  linkTask,
  askConfirm,
  onBack,
  onChanged,
}: {
  groupId: string;
  linkTask: LinkTask;
  askConfirm: AskConfirm;
  onBack: () => void;
  onChanged: () => void;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const bumpLink = useUiStore((s) => s.bumpClipboardLink);
  const closeDrawer = useUiStore((s) => s.closeClipboard);
  const [group, setGroup] = useState<ClipboardGroup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [splitSelected, setSplitSelected] = useState<string[]>([]);
  const [splitName, setSplitName] = useState("");
  /** 整理模式：显示拆分选择与上移/下移（高级操作），默认只显示主操作 */
  const [tidy, setTidy] = useState(false);
  const [itemDetailId, setItemDetailId] = useState<string | null>(null);
  /** 分组内容里点缩略图直接打开的原图灯箱 */
  const [previewImage, setPreviewImage] = useState<ClipboardItem | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  /**
   * 正在离场的行：`group` 立刻落到服务端结果，这些行作为视觉快照按原位多渲染一会，
   * 各自的定时器到点只摘掉自己。连续移除多行时互不覆盖，也不会把旧顺序写回去。
   */
  const [exitRows, setExitRows] = useState<ExitRow[]>([]);
  const backRef = useRef<HTMLButtonElement>(null);

  const exitingRows = new Map(exitRows.map((e) => [e.row.id, e]));
  const rows = mergeRows(group?.items, exitRows);
  const rowOrder = (group?.items.map((i) => i.id).join("|") ?? "") + `#${exitRows.length}`;
  /** 纯图片分组（且不在整理模式）用双列缩略图卡片；混合分组保留原顺序列表。 */
  const showGrid = isImageGrid(tidy, rows);
  /** 灯箱只在这张分组内的图片之间切换，顺序与分组真实顺序一致（跳过文字/文件）。 */
  const groupImages = imageRows(rows);

  const { rowListRef, rowEls, rowTimers } = useRowExitLayout(exitRows, showGrid, rowOrder);

  /**
   * 让一行以收拢淡出离场：高度在还以正常高度渲染时实测一次，
   * 各行的定时器只摘掉自己；结束时把焦点交还给相邻行或返回按钮。
   */
  function scheduleRowExit(row: ClipboardItem, index: number, height: number, anchorId: string | null) {
    setExitRows((prev) => [...prev, { row, index, height }]);
    const timer = window.setTimeout(
      () => {
        rowTimers.current = rowTimers.current.filter((t) => t !== timer);
        setExitRows((prev) => prev.filter((e) => e.row.id !== row.id));
        if (anchorId) {
          const el = rowListRef.current?.querySelector<HTMLElement>(
            `[data-clip-row="${CSS.escape(anchorId)}"] :is(.clip-group-item-main, .clip-shot-info)`,
          );
          // 锚点行也可能已进入离场（inert 接管不了焦点），这时退回返回按钮
          if (el && !el.closest("[inert]")) {
            el.focus();
            return;
          }
        }
        backRef.current?.focus();
      },
      prefersReducedMotion() ? 0 : EXIT_MS,
    );
    rowTimers.current.push(timer);
  }

  async function reload() {
    try {
      const g = await clipboardGroup(groupId);
      setGroup(g);
      setNameInput(g.name);
      return g;
    } catch (e) {
      showToast(`读取分组失败：${errorMessage(e)}`, { kind: "error" });
      return null;
    }
  }

  useEffect(() => {
    let alive = true;
    setGroup(null);
    setSplitSelected([]);
    setRenaming(false);
    setItemDetailId(null);
    clipboardGroup(groupId)
      .then((g) => {
        if (alive) {
          setGroup(g);
          setNameInput(g.name);
        }
      })
      .catch((e) => {
        if (alive) {
          showToast(`读取分组失败：${errorMessage(e)}`, { kind: "error" });
          onBack();
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  function reportCopy(r: CopyReport) {
    const { text, kind } = copyReportMessage(r);
    showToast(text, { kind });
  }

  async function onCopyRich() {
    setBusy("copy-rich");
    try {
      reportCopy(await clipboardCopyGroupRich(groupId));
    } catch (e) {
      showToast(`复制富文本失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onCopyFiles() {
    setBusy("copy-files");
    try {
      reportCopy(await clipboardCopyGroupFiles(groupId));
    } catch (e) {
      showToast(`复制文件失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onToggle(flag: "favorite" | "pinned") {
    try {
      const updated = await clipboardToggleGroup(groupId, flag);
      setGroup(updated);
      // 排序可能因置顶而变，静默刷新拿新顺序；图标已经就地翻转，不用等这一趟
      showToast(
        flag === "favorite"
          ? updated.favorite ? "已收藏分组" : "已取消收藏，内容仍保留在历史中"
          : updated.pinned ? "已置顶分组，将排到前面" : "已取消置顶分组",
        { kind: "success" },
      );
      onChanged();
    } catch (e) {
      showToast(`更新分组置顶失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  async function onCloseGroup() {
    setBusy("close");
    try {
      setGroup(await clipboardCloseGroup(groupId));
      showToast("分组已结束收集；之后的新截图会开启新分组", { kind: "success" });
      onChanged();
    } catch (e) {
      showToast(`结束分组失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onRename() {
    if (!nameInput.trim()) return;
    setBusy("rename");
    try {
      setGroup(await clipboardRenameGroup(groupId, nameInput.trim()));
      setRenaming(false);
      onChanged();
    } catch (e) {
      showToast(`重命名失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onMove(itemId: string, delta: -1 | 1) {
    if (!group) return;
    const idx = group.items.findIndex((i) => i.id === itemId);
    if (idx < 0 || idx + delta < 0 || idx + delta >= group.items.length) return;
    setBusy("move");
    try {
      setGroup(await clipboardMoveGroupItem(groupId, itemId, idx + delta));
      onChanged();
    } catch (e) {
      showToast(`排序失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onRemove(itemId: string) {
    // 位置必须按**实际展示顺序**（含仍在离场的行）计算：连续移除时后端列表
    // 已经少了先前移除的条目，按 group.items 找索引会让后移除的行钉到
    // 已离场行的前面，顺序错乱。
    const displayIndex = rows.findIndex((r) => r.id === itemId);
    const row = displayIndex >= 0 ? rows[displayIndex] : undefined;
    const anchorId = row ? findRowAnchor(rows, exitingRows, [itemId]) : null;
    // 高度在请求发出前测一次：此时这一行一定还以正常高度渲染
    const height = row ? (rowEls.current.get(itemId)?.offsetHeight ?? 0) : 0;
    setBusy("remove");
    try {
      const next = await clipboardRemoveGroupItem(groupId, itemId);
      setGroup(next);
      setSplitSelected((s) => s.filter((x) => x !== itemId));
      showToast(
        row
          ? `已把「${objectHint(row)}」从分组移除，内容仍保留在历史中`
          : "已从分组移除（内容仍保留在历史中）",
        { kind: "info" },
      );
      onChanged();
      if (row) {
        // 后端已经解除关联；先让这一行收拢淡出，动画结束只摘掉自己。
        scheduleRowExit(row, displayIndex, height, anchorId);
      }
    } catch (e) {
      showToast(`从分组移除失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onSplit() {
    if (splitSelected.length === 0) return;
    const before = group?.items.length ?? 0;
    setBusy("split");
    try {
      const g = await clipboardSplitGroup(groupId, splitSelected, splitName.trim() || "拆分分组");
      const movedCount = Math.max(0, before - g.items.length);
      // 拆分成功的条目用与移除一致的收拢离场；失败走 catch，不播任何成功动画。
      // 焦点锚点对所有被拆行统一取一次（拆分块之后的第一个存活行）。
      const anchorId = findRowAnchor(rows, exitingRows, splitSelected);
      const leaving = rows
        .filter((r) => splitSelected.includes(r.id))
        .map((r) => ({
          row: r,
          index: rows.findIndex((x) => x.id === r.id),
          height: rowEls.current.get(r.id)?.offsetHeight ?? 0,
        }));
      setSplitSelected([]);
      setSplitName("");
      for (const e of leaving) scheduleRowExit(e.row, e.index, e.height, anchorId);
      // 服务端已把条目移入新分组：刷新拿到真实数据，被拆行由快照按原位钉住
      // 播完离场，剩余行不会被挤跳。
      await reload();
      showToast(
        `已把 ${movedCount} 项拆分为新分组，本分组剩 ${g.items.length} 项`,
        { kind: "success" },
      );
      onChanged();
    } catch (e) {
      showToast(`拆分失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onLinkGroup() {
    if (!linkTask) return;
    try {
      await clipboardLinkTask(linkTask.id, "group", groupId);
      bumpLink();
      showToast(`已关联到任务「${linkTask.title}」`, { kind: "success" });
      closeDrawer();
    } catch (e) {
      showToast(`关联失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  function onDelete(alsoItems: boolean) {
    if (!group) return;
    askConfirm({
      title: `删除分组「${group.name}」？`,
      detail: alsoItems
        ? "分组内容会一并删除；仍被其他分组或任务引用的条目会保留。"
        : "只删除分组本身，分组内的历史条目仍保留在历史列表。",
      confirmLabel: alsoItems ? "删除分组及内容" : "删除分组",
      danger: true,
      run: async () => {
        try {
          const r = await clipboardDeleteGroup(groupId, alsoItems);
          // 判定与文案和卡片列表共用：`deleted` 只统计条目，分组删没删看 groups_deleted
          const feedback = groupDeleteFeedback(group.name, alsoItems, r);
          if (!feedback.removed) {
            // 并发下已被别处删掉：不演成功、不本地移除，交给刷新定性
            showToast(feedback.message, { kind: feedback.kind });
            onChanged();
            onBack();
            return;
          }
          showToast(feedback.message, { kind: feedback.kind });
          // 立刻从本地视图摘掉已确认删除的内容：否则返回列表时到下一次刷新落地之前，
          // 会短暂看到已经删掉的东西。有条目因仍被引用而保留时分不清是哪几条，
          // 宁可让刷新来定性，也不能把保留的条目本地抹掉（看起来像丢数据）。
          const gone = [groupId];
          if (alsoItems && r.retained_shared === 0) gone.push(...group.items.map((i) => i.id));
          useClipboardStore.getState().endExit(gone);
          onChanged();
          onBack();
        } catch (e) {
          showToast(`删除分组失败：${errorMessage(e)}`, { kind: "error" });
        }
      },
    });
  }

  const onToggleSelect = (id: string) =>
    setSplitSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const onToggleTidy = () => {
    if (tidy) setSplitSelected([]);
    setTidy((v) => !v);
  };

  if (itemDetailId) {
    return (
      <ClipboardItemDetail
        itemId={itemDetailId}
        linkTask={linkTask}
        askConfirm={askConfirm}
        onBack={async () => {
          setItemDetailId(null);
          await reload();
        }}
        onChanged={() => {
          void reload();
          onChanged();
        }}
      />
    );
  }

  if (pasteOpen && group) {
    return (
      <PastePanel groupId={group.id} groupName={group.name} onBack={() => setPasteOpen(false)} />
    );
  }

  if (!group) {
    return (
      <div className="clip-detail">
        <div className="clip-detail-head">
          <button className="icon-btn sm" onClick={onBack} data-tip="返回" aria-label="返回分组列表">
            <ArrowLeft size={13} />
          </button>
          <span>分组详情</span>
        </div>
        <div className="clip-loading">正在读取分组…</div>
      </div>
    );
  }

  const preflight = copyPreflight(group.items);

  return (
    <div className="clip-detail">
      <ClipboardGroupDetailHeader
        group={group}
        backRef={backRef}
        onBack={onBack}
        onToggle={onToggle}
        onDeleteKeep={() => onDelete(false)}
      />

      <div className="clip-detail-body">
        <ClipboardGroupMetaActions
          group={group}
          preflight={preflight}
          busy={busy}
          tidy={tidy}
          renaming={renaming}
          nameInput={nameInput}
          linkTask={linkTask}
          onLinkGroup={onLinkGroup}
          onCopyRich={onCopyRich}
          onCopyFiles={onCopyFiles}
          onOpenPaste={() => setPasteOpen(true)}
          onCloseGroup={onCloseGroup}
          onToggleRename={() => setRenaming((v) => !v)}
          onRenameInputChange={setNameInput}
          onRename={onRename}
          onCancelRename={() => setRenaming(false)}
          onToggleTidy={onToggleTidy}
        />

        <ClipboardGroupMemberList
          rowListRef={rowListRef}
          rowEls={rowEls}
          rows={rows}
          exitingRows={exitingRows}
          showGrid={showGrid}
          tidy={tidy}
          splitSelected={splitSelected}
          busy={busy}
          onToggleSelect={onToggleSelect}
          onMove={onMove}
          onRemove={onRemove}
          onOpenDetail={setItemDetailId}
          onOpenPreview={setPreviewImage}
        />

        <ClipboardGroupSplitBar
          count={splitSelected.length}
          splitName={splitName}
          busy={busy}
          onNameChange={setSplitName}
          onSplit={onSplit}
          onClear={() => setSplitSelected([])}
        />

        <ClipboardGroupFooterPanel
          group={group}
          linkTask={linkTask}
          onDeleteAll={() => onDelete(true)}
        />
      </div>

      {previewImage && (
        <ImageLightbox
            item={previewImage}
            items={groupImages}
            askConfirm={askConfirm}
            onClose={() => setPreviewImage(null)}
        />
      )}
    </div>
  );
}
