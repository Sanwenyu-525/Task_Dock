import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TERMINAL_SUGGESTIONS,
  terminalSuggestions,
} from "../../../lib/filesWorkspace/addressInput";
import { breadcrumbSegments, parentOf, pickCrumbView } from "../../../lib/filesWorkspace/pathUtils";
import type { FolderTab } from "../../../store/useFilesWorkspaceStore";
import type { AddressError } from "./paneTypes";

type UsePaneChromeArgs = {
  dirPath: string;
  activeTabId: string | null;
  paneId: string;
  workspaceScope: string;
  tab: FolderTab | null | undefined;
};

/**
 * 窗格「外框」状态：地址栏编辑事务 + 面包屑自适应 + 前进/后退可用性。
 *
 * 地址栏编辑有一套身份机制：每次取消/重进都递增 token，旧异步结果据此丢弃；
 * 切换标签/窗格/项目作用域时整体作废，绝不把旧目录输入提交到新标签。
 */
export function usePaneChrome({ dirPath, activeTabId, paneId, workspaceScope, tab }: UsePaneChromeArgs) {
  const [pathEdit, setPathEdit] = useState<string | null>(null);
  /**
   * 地址栏编辑态的格式/校验错误。路径存在性等运行时错误也只在这里表达：
   * 校验失败不写标签错误态、不改导航历史。
   */
  const [addressError, setAddressError] = useState<null | AddressError>(null);
  /** 地址栏提交事务进行中（校验/启动）；期间忽略重复提交。 */
  const [addressPending, setAddressPending] = useState(false);
  /** 建议层高亮项与「本次编辑已按 Escape 收起建议」标记。 */
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestDismissed, setSuggestDismissed] = useState(false);
  /** 提交事务身份：每次取消/重新进入编辑都会递增，旧异步结果据此丢弃。 */
  const addressEditTokenRef = useRef(0);
  /** 在途保护（同步判定，避免同一帧内重复进入）。 */
  const addressPendingRef = useRef(false);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  /** Ctrl+L 进入编辑态时全选路径；鼠标点击进入不强制全选（02 §2.2）。 */
  const selectAllOnOpenRef = useRef(false);

  /** 地址栏编辑身份作废：切换标签/窗格/项目、Escape、失焦、重新进入编辑都会调用。 */
  const invalidateAddressEdit = useCallback((): number => {
    addressEditTokenRef.current += 1;
    addressPendingRef.current = false;
    setAddressPending(false);
    return addressEditTokenRef.current;
  }, []);

  /** 退出编辑：作废在途事务，清空格式错误与建议层。 */
  const closeAddressEdit = useCallback((): void => {
    invalidateAddressEdit();
    setPathEdit(null);
    setAddressError(null);
    setSuggestDismissed(false);
  }, [invalidateAddressEdit]);

  /** 进入编辑态（Ctrl+L 或点击面包屑）：先作废任何在途事务。 */
  const beginAddressEdit = useCallback(
    (value: string): void => {
      invalidateAddressEdit();
      setAddressError(null);
      setSuggestDismissed(false);
      setSuggestIndex(0);
      setPathEdit(value);
    },
    [invalidateAddressEdit],
  );

  /**
   * Ctrl+L 进入编辑态后全选路径（02 §2.2）。放在 effect 而不是 autoFocus 上：
   * 输入框是本次渲染才挂载的，select() 必须在节点存在之后执行。
   * 鼠标点击进入编辑态不置位，因此不强选、不抢光标位置。
   */
  useEffect(() => {
    if (pathEdit === null || !selectAllOnOpenRef.current) return;
    selectAllOnOpenRef.current = false;
    const input = pathInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [pathEdit]);

  /**
   * 切换标签 / 窗格 / 项目作用域时作废地址栏事务（R2）：
   * 编辑态、在途校验与旧结果都必须丢弃。
   */
  useEffect(() => {
    closeAddressEdit();
  }, [activeTabId, dirPath, paneId, workspaceScope, closeAddressEdit]);

  /** 建议层：只在输入是白名单命令前缀时出现；Escape 收起后本次编辑内不再弹出。 */
  const addressSuggestions = useMemo(() => {
    if (pathEdit === null || suggestDismissed) return [];
    const matched = new Set(terminalSuggestions(pathEdit).map((item) => item.terminal));
    return TERMINAL_SUGGESTIONS.filter((item) => matched.has(item.terminal));
  }, [pathEdit, suggestDismissed]);

  // ── 面包屑 ──────────────────────────────────────────────────────────
  const crumbs = useMemo(() => breadcrumbSegments(dirPath), [dirPath]);
  /**
   * 面包屑自适应（2026-11-29 验收补充）：容器宽度足以容纳全部段落时显示完整路径，
   * 放不下才按既有规则折叠中段（窄窗格行为不变）。宽度来自 ResizeObserver 实测；
   * 未测量（0）时沿用旧的按段数规则，不回退任何既有收纳。
   */
  const [crumbsWidth, setCrumbsWidth] = useState(0);
  const crumbsInnerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = crumbsInnerRef.current;
    if (!el) return;
    const measure = () => setCrumbsWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pathEdit]);
  const crumbView = useMemo(() => pickCrumbView(crumbs, crumbsWidth), [crumbs, crumbsWidth]);

  const canBack = tab ? tab.historyIndex > 0 : false;
  const canForward = tab ? tab.historyIndex < tab.history.length - 1 : false;
  const canUp = Boolean(parentOf(dirPath));

  return {
    pathEdit,
    setPathEdit,
    addressError,
    setAddressError,
    addressPending,
    setAddressPending,
    suggestIndex,
    setSuggestIndex,
    suggestDismissed,
    setSuggestDismissed,
    addressSuggestions,
    addressPendingRef,
    addressEditTokenRef,
    pathInputRef,
    selectAllOnOpenRef,
    invalidateAddressEdit,
    closeAddressEdit,
    beginAddressEdit,
    crumbs,
    crumbsInnerRef,
    crumbView,
    canBack,
    canForward,
    canUp,
  };
}
