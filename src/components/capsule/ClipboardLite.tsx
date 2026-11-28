//! 剪贴板面板（胶囊内，对照 `docs/design-refs/v07/停靠效果图/03-clipboard.png`）。
//!
//! 数据：**不再自持列表**。视图来自 `useClipboardStore.lite`（挂载时按当前
//! 分段/搜索读取一次真实查询，每类上限 30；切换分段复用 store 内的每类缓存），
//! 实时更新复用 store 里全局唯一的 clipboard-changed 监听（引用计数，不会重复
//! 注册，事件按当前筛选刷新）；缩略图走既有 `ClipboardThumb`（进程内缓存、上限 240）。
//! 敏感内容只在展开面板内出现，轨道上永远不显示正文。
//!
//! 安全约束（与完整剪贴板工作区一致）：
//! - Dock 内复制由后端标记为内部复制，**不会**再次写回历史；
//! - 复制后不刷新列表（历史顺序不因复制而跳动）；
//! - 参考图里的勾选框代表多选，但 Lite 面板没有批量接口 —— 这里**不画**
//!   不可操作的勾选框，改为「类型色块 + 单项复制 + 进入完整页面做批量操作」。
//!
//! 分段筛选（全部/文字/链接/富文本/图片/文件）与完整页 KIND_CHIPS 同一套
//! 后端 kind 原值，**由后端查询表达**（不再「先取 20 条再本地过滤」）；
//! 搜索走后端 search 参数，250ms 防抖。
//!
//! 暂停/恢复监听：走 `useLifecycleStore.setPaused("clipboard")`（写既有
//! clipboard_paused 设置键，与完整页/设置页同一意图源），写库后回读
//! clipboard_status 呈现真实状态；监听关闭/配置异常 ≠ 已暂停，由监听状态行
//! 六态区分。截图组（groups）只在全部/图片分段展示。
//!
//! 拆分说明：本文件只保留状态与编排骨架（分段/搜索查询表达、监听暂停恢复、
//! 粘贴意图消费、视图栈导航事务）；区块与纯计算已拆到同目录
//! `ClipboardLite.*` 子组件 / hook / compute 文件，导出契约不变。

import { useCallback, useMemo } from "react";
import { useLocale } from "../../hooks/useLocale";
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
import { useSearchQuery } from "./ClipboardLite.useSearchQuery";
import { usePanelData } from "./ClipboardLite.usePanelData";
import { useViewStack } from "./ClipboardLite.useViewStack";
import { useCopyActions } from "./ClipboardLite.useCopyActions";
import { useMonitorToggle } from "./ClipboardLite.useMonitorToggle";
import { usePasteIntent } from "./ClipboardLite.usePasteIntent";

export default function ClipboardLite() {
  const { t } = useLocale();

  // 分段 / 搜索的查询表达（250ms 防抖在 hook 内）。
  const { filter, setFilter, searchInput, setSearchInput, search } = useSearchQuery();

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
  } = usePanelData(filter, search);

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

  /** 当前分段+搜索的查询（重试/刷新共用；无参 = 重复最近一次目标查询并跳过缓存）。 */
  const refreshCurrent = useCallback(
    () => loadLite({ kind: filter, search }, { force: true }),
    [loadLite, filter, search],
  );

  const model = deriveListModel({
    liteFilter,
    filter,
    search,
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

  // 二级视图：只替换面板内容（不新开窗口、不改面板尺寸），下层视图保持挂载，
  // 因此截图组 → 原图 → 返回组时无需重新请求；每层各自接入 overlayStack。
  if (views.length > 0) {
    return (
      <ClipboardLiteViewStack
        views={views}
        liveGroups={lite?.groups}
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
      />

      <ClipboardLiteListBody
        listRef={listRef}
        dataError={model.dataError}
        items={items}
        dataReady={model.dataReady}
        empty={model.empty}
        trulyEmpty={model.trulyEmpty}
        search={search}
        groups={groups}
        showGroups={model.showGroups}
        covers={covers}
        list={model.list}
        copiedId={copied}
        onRefreshCurrent={refreshCurrent}
        onOpenFull={openFull}
        onOpenView={openView}
        onPasteGroup={openPaste}
        onCopyGroup={copyGroup}
        onCopyItem={copyItem}
        onCopySwitch={openCopySwitch}
      />

      <ClipboardLiteFooter onOpenFull={openFull} />
    </>
  );
}
