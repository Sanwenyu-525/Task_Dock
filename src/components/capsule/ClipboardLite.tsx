//! 剪贴板面板（胶囊内，对照 `docs/design-refs/v07/停靠效果图/03-clipboard.png`）。
//!
//! 数据：**不再自持列表**。视图来自 `useClipboardStore.lite`（挂载时按当前
//! 分段/搜索/仅看收藏读取一次真实查询，每类上限 30；切换分段复用 store 内的每类缓存），
//! 实时更新复用 store 里全局唯一的 clipboard-changed 监听（引用计数，不会重复
//! 注册，事件按当前筛选刷新）；缩略图走既有 `ClipboardThumb`（进程内缓存、上限 240）。
//! 敏感内容只在展开面板内出现，轨道上永远不显示正文。
//!
//! 安全约束（与完整剪贴板工作区一致）：
//! - Dock 内复制由后端标记为内部复制，**不会**再次写回历史；
//! - 复制后不刷新列表（历史顺序不因复制而跳动）；
//! - 参考图里的勾选框代表多选，但 Lite 面板没有批量接口 —— 这里**不画**
//!   不可操作的勾选框，改为「类型色块 + 单项复制 + 更多内联操作 + 进入完整页面做批量操作」。
//!
//! 分段筛选（全部/文字/链接/富文本/图片/文件）与完整页 KIND_CHIPS 同一套
//! 后端 kind 原值，**由后端查询表达**（不再「先取 20 条再本地过滤」）；
//! 搜索走后端 search 参数，250ms 防抖；「仅看收藏」走同一后端 favorite 过滤，
//! 只属于本次面板会话，收藏模式下不展示截图分组。
//!
//! 行尾只保留「复制 + 更多」两个 28px 按钮；收藏/置顶/复制并切换/删除在该行
//! 下方展开内联操作条（胶囊被 Win32 区域裁切，不用浮层菜单）。收藏/置顶/删除
//! 走 store 的轻量动作：成功后同步 patch 并按最近目标刷新校准，失败内联提示。
//!
//! 暂停/恢复监听：走 `useLifecycleStore.setPaused("clipboard")`（写既有
//! clipboard_paused 设置键，与完整页/设置页同一意图源），写库后回读
//! clipboard_status 呈现真实状态；监听关闭/配置异常 ≠ 已暂停，由监听状态行
//! 六态区分。
//!
//! 拆分说明：本文件只保留状态与编排骨架（分段/搜索/收藏筛选、监听暂停恢复、
//! 粘贴意图消费、视图栈导航事务、行内动作与删除确认）；区块与纯计算已拆到
//! 同目录 `ClipboardLite.*` 子组件 / hook / compute 文件，导出契约不变。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardItem } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { useClipboardStore } from "../../store/useClipboardStore";
import { openFullApp } from "./actions";
import {
  buildHeadSub,
  deriveListModel,
  filterOptions,
} from "./ClipboardLite.compute";
import ClipboardLitePanelHead from "./ClipboardLite.PanelHead";
import ClipboardLiteFilterBar from "./ClipboardLite.FilterBar";
import ClipboardLiteListBody from "./ClipboardLite.ListBody";
import ClipboardLiteFooter from "./ClipboardLite.Footer";
import ClipboardLiteViewStack from "./ClipboardLite.ViewStack";
import { liteTitle } from "./ClipboardLiteViews";
import { useSearchQuery } from "./ClipboardLite.useSearchQuery";
import { usePanelData } from "./ClipboardLite.usePanelData";
import { useViewStack } from "./ClipboardLite.useViewStack";
import { useCopyActions } from "./ClipboardLite.useCopyActions";
import { useMonitorToggle } from "./ClipboardLite.useMonitorToggle";
import { usePasteIntent } from "./ClipboardLite.usePasteIntent";

export default function ClipboardLite() {
  const { t } = useLocale();

  // 分段 / 搜索 / 仅看收藏的查询表达（250ms 防抖在 hook 内）。
  const {
    filter,
    setFilter,
    favoriteOnly,
    setFavoriteOnly,
    searchInput,
    setSearchInput,
    search,
  } = useSearchQuery();

  // 列表 / 监听状态订阅、挂载生命周期、查询、封面补读、复制勾选态。
  const {
    lite,
    liteStatus,
    liteFilter,
    liteTotal,
    monitor,
    loadLite,
    loadMonitor,
    groups,
    items,
    covers,
    copied,
    setCopied,
  } = usePanelData(filter, search, favoriteOnly);

  const toggleLiteItemFlag = useClipboardStore((s) => s.toggleLiteItemFlag);
  const deleteLiteItem = useClipboardStore((s) => s.deleteLiteItem);

  // 二级视图栈导航事务与列表滚动位置记忆。
  const { views, listRef, openView, pushView, closeTop, openCopySwitch } = useViewStack();

  // 条目 / 分组复制动作与失败归类提示。
  const { copyItem, copyGroup, copyDetailItem, copyDetailGroup } = useCopyActions(setCopied);

  // 监听暂停 / 恢复意图与六态派生。
  const {
    clipboardPaused,
    pausePending,
    pauseUnavailable,
    monitorInfo,
    togglePause,
  } = useMonitorToggle(monitor, loadMonitor);

  // 逐项粘贴入口：意图绑定到本次导航事务，导航成功后才写入 Store。
  const { openPaste } = usePasteIntent();

  const [confirmDelete, setConfirmDelete] = useState<ClipboardItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const timers = useRef(new Set<number>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((id) => window.clearTimeout(id));
      pending.clear();
    };
  }, []);

  const flash = useCallback((message: string) => {
    setNotice(message);
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setNotice((cur) => (cur === message ? null : cur));
    }, 2400);
    timers.current.add(timer);
  }, []);

  // 删除确认 3s 自动收起；请求进行中不收起，避免危险态长期停留或中途消失。
  useEffect(() => {
    if (!confirmDelete || busyId === confirmDelete.id) return;
    const timer = window.setTimeout(() => setConfirmDelete(null), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete, busyId]);

  // 筛选/搜索变化：关闭当前删除确认，避免对已不可见的条目执行删除。
  useEffect(() => {
    setConfirmDelete(null);
  }, [filter, search, favoriteOnly]);

  /** 当前分段+搜索+收藏范围的查询（重试/刷新共用；强制跳过缓存并重复最近目标）。 */
  const refreshCurrent = useCallback(
    () =>
      loadLite(
        { kind: filter, search, ...(favoriteOnly ? { favorite: true } : {}) },
        { force: true },
      ),
    [loadLite, filter, search, favoriteOnly],
  );

  const model = deriveListModel({
    liteFilter,
    filter,
    search,
    favorite: favoriteOnly,
    items,
    groups,
    liteTotal,
    liteStatus,
    liteIsNull: lite === null,
  });

  const headSub = buildHeadSub({
    loadingData: model.loadingData,
    dataError: model.dataError,
    items,
    dataReady: model.dataReady,
    shownRows: model.shownRows,
    totalKnown: model.totalKnown,
    liteTotal,
    showGroups: model.showGroups,
    groupsCount: groups.length,
    t,
  });

  const filters = useMemo(() => filterOptions(t), [t]);

  const openFull = useCallback(() => openFullApp("clipboard"), []);

  const runToggleFlag = useCallback(
    async (item: ClipboardItem, flag: "favorite" | "pinned") => {
      if (busyId) return;
      setBusyId(item.id);
      try {
        const { item: updated, stale } = await toggleLiteItemFlag(item.id, flag);
        const base =
          flag === "favorite"
            ? t(updated.favorite ? "capsule.clipboard.favorited" : "capsule.clipboard.unfavorited")
            : t(updated.pinned ? "capsule.clipboard.pinned" : "capsule.clipboard.unpinned");
        flash(stale ? `${base} · ${t("capsule.clipboard.flagStale")}` : base);
      } catch {
        flash(t("capsule.clipboard.flagFailed"));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, flash, t, toggleLiteItemFlag],
  );

  const requestDelete = useCallback(
    (item: ClipboardItem) => {
      if (busyId) return;
      setConfirmDelete(item);
    },
    [busyId],
  );

  const runDelete = useCallback(
    async (item: ClipboardItem) => {
      if (busyId) return;
      setBusyId(item.id);
      try {
        const { stale } = await deleteLiteItem(item.id);
        setConfirmDelete(null);
        flash(
          stale
            ? `${t("capsule.clipboard.deleted")} · ${t("capsule.clipboard.flagStale")}`
            : t("capsule.clipboard.deleted"),
        );
      } catch {
        flash(t("capsule.clipboard.deleteFailed"));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, deleteLiteItem, flash, t],
  );

  const showAll = useCallback(() => {
    if (busyId) return;
    setFavoriteOnly(false);
  }, [busyId, setFavoriteOnly]);

  // 二级视图：只替换面板内容（不新开窗口、不改面板尺寸），下层视图保持挂载，
  // 因此截图组 → 原图 → 返回组时无需重新请求；每层各自接入 overlayStack。
  if (views.length > 0) {
    return (
      <ClipboardLiteViewStack
        views={views}
        liveGroups={favoriteOnly ? [] : lite?.groups}
        onBack={closeTop}
        onPushView={pushView}
        onOpenFull={openFull}
        onCopyItem={copyDetailItem}
        onCopyGroup={copyDetailGroup}
        onPasteGroup={openPaste}
      />
    );
  }

  return (
    <>
      <ClipboardLitePanelHead
        title={t("capsule.clipboard.title")}
        sub={headSub}
        paused={clipboardPaused}
        pausePending={pausePending}
        pauseUnavailable={pauseUnavailable}
        monitor={monitor}
        monitorInfo={monitorInfo}
        onTogglePause={togglePause}
        onRecheckMonitor={loadMonitor}
      />

      <ClipboardLiteFilterBar
        filter={filter}
        options={filters}
        onFilterChange={setFilter}
        searchInput={searchInput}
        onSearchInputChange={setSearchInput}
        favoriteOnly={favoriteOnly}
        onToggleFavoriteOnly={() => {
          if (busyId) return;
          setFavoriteOnly(!favoriteOnly);
        }}
      />

      <ClipboardLiteListBody
        listRef={listRef}
        dataError={model.dataError}
        items={items}
        dataReady={model.dataReady}
        empty={model.empty}
        trulyEmpty={model.trulyEmpty}
        search={search}
        favoriteOnly={favoriteOnly}
        groups={groups}
        showGroups={model.showGroups}
        covers={covers}
        list={model.list}
        copiedId={copied}
        busyId={busyId}
        onRefreshCurrent={refreshCurrent}
        onOpenFull={openFull}
        onShowAll={showAll}
        onOpenView={openView}
        onPasteGroup={openPaste}
        onCopyGroup={copyGroup}
        onCopyItem={copyItem}
        onCopySwitch={openCopySwitch}
        onToggleFlag={(item, flag) => void runToggleFlag(item, flag)}
        onRequestDelete={requestDelete}
      />

      {confirmDelete && (
        <div
          className="cap-card cap-confirm"
          role="alertdialog"
          aria-label={t("capsule.clipboard.deleteConfirmAria")}
        >
          <p className="cap-confirm-text">
            {t("capsule.clipboard.deleteConfirmTitle", { title: liteTitle(confirmDelete) })}
            <span>{t("capsule.clipboard.deleteConfirmDetail")}</span>
          </p>
          <div className="cap-confirm-actions">
            <button
              type="button"
              className="cap-mini cap-confirm-danger"
              disabled={busyId === confirmDelete.id}
              onClick={() => void runDelete(confirmDelete)}
            >
              {t("capsule.clipboard.delete")}
            </button>
            <button
              type="button"
              className="cap-mini"
              disabled={busyId === confirmDelete.id}
              onClick={() => setConfirmDelete(null)}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}

      <ClipboardLiteFooter onOpenFull={openFull} notice={notice} />
    </>
  );
}
