import { useCallback } from "react";
import { runBrowseSystemAction } from "../browse/useBrowseActions";
import { classifyAddressInput, type TerminalKind } from "../../../lib/filesWorkspace/addressInput";
import { validateFolderPath } from "../../../lib/filesWorkspace/folderPicker";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { mapFolderReason, type AddressError } from "./paneTypes";

type UsePaneAddressSubmitArgs = {
  paneId: string;
  dirPath: string;
  pathEdit: string | null;
  setPathEdit: (value: string | null) => void;
  setAddressError: (error: AddressError | null) => void;
  setSuggestDismissed: (value: boolean) => void;
  setAddressPending: (value: boolean) => void;
  addressPendingRef: { current: boolean };
  addressEditTokenRef: { current: number };
  closeAddressEdit: () => void;
  t: UseLocaleResult["t"];
  recordSystemActionFailure: (actionName: string, error: unknown, display: string) => void;
  describeTerminalError: (error: unknown, kind?: TerminalKind) => string;
};

/**
 * 地址栏的两条提交路径：执行终端命令与路径导航。
 *
 * 路径意图先做只读可用性校验，成功后才导航；失败保留输入、原目录、选择、历史与
 * 最近目录。异步期间同一窗格只允许一次提交，结果返回时 paneId / tabId / 工作区
 * 作用域 / 编辑身份任一变化都丢弃，不落状态。
 */
export function usePaneAddressSubmit({
  paneId,
  dirPath,
  pathEdit,
  setPathEdit,
  setAddressError,
  setSuggestDismissed,
  setAddressPending,
  addressPendingRef,
  addressEditTokenRef,
  closeAddressEdit,
  t,
  recordSystemActionFailure,
  describeTerminalError,
}: UsePaneAddressSubmitArgs) {
  const store = useFilesWorkspaceStore;

  /**
   * 从地址栏执行终端命令：编辑态保持到启动结果返回。
   * 成功才关闭；失败保留输入与行内提示，用户可直接重试。
   */
  const runAddressTerminal = useCallback(
    async (kind: TerminalKind): Promise<void> => {
      if (addressPendingRef.current) return;
      const token = addressEditTokenRef.current;
      const snapshot = store.getState();
      const tabId = snapshot.panes[paneId]?.activeTabId ?? null;
      const scopeKey = snapshot.stateKey;
      addressPendingRef.current = true;
      setAddressPending(true);
      setAddressError(null);
      try {
        await runBrowseSystemAction("terminal", dirPath, kind);
        if (token !== addressEditTokenRef.current) return;
        if (store.getState().stateKey !== scopeKey) return;
        if (store.getState().panes[paneId]?.activeTabId !== tabId) return;
        setPathEdit(null);
        setSuggestDismissed(false);
      } catch (error) {
        // 失败的归属与文案交给统一出口；保留原始错误标记，只展示一次。
        recordSystemActionFailure(
          t("fw.menu.openTerminal"),
          error,
          describeTerminalError(error, kind),
        );
      } finally {
        if (token === addressEditTokenRef.current) {
          addressPendingRef.current = false;
          setAddressPending(false);
        }
      }
    },
    [addressEditTokenRef, addressPendingRef, describeTerminalError, dirPath, paneId, recordSystemActionFailure,
      setAddressError, setAddressPending, setPathEdit, setSuggestDismissed, store, t],
  );

  /**
   * 地址栏提交事务（R2）：
   * 路径意图先在 `validateFolderPath` 做只读可用性校验，**成功后才** `openInPane`；
   * 失败保留输入、原目录、选择、历史与最近目录。异步期间同一窗格只允许一次提交，
   * 结果返回时 paneId / tabId / 工作区作用域 / 编辑身份任一变化都丢弃，不落状态。
   */
  const submitAddressInput = useCallback(async (): Promise<void> => {
    if (addressPendingRef.current) return;
    const raw = pathEdit ?? "";
    const intent = classifyAddressInput(raw, dirPath);
    if (intent.kind === "invalid") {
      if (intent.reason !== "empty") setAddressError(intent.reason);
      return;
    }
    if (intent.kind === "open-terminal") {
      await runAddressTerminal(intent.terminal);
      return;
    }
    if (intent.kind === "noop") {
      closeAddressEdit();
      return;
    }
    if (intent.kind === "navigate-up") {
      closeAddressEdit();
      store.getState().navigate(paneId, "up");
      return;
    }

    const snapshot = store.getState();
    const tabId = snapshot.panes[paneId]?.activeTabId ?? null;
    const scopeKey = snapshot.stateKey;
    const token = addressEditTokenRef.current;
    addressPendingRef.current = true;
    setAddressPending(true);
    setAddressError(null);
    try {
      const result = await validateFolderPath(intent.path);
      if (token !== addressEditTokenRef.current) return;
      const current = store.getState();
      if (current.stateKey !== scopeKey) return;
      if (current.panes[paneId]?.activeTabId !== tabId) return;
      if (result.status !== "ok") {
        const reason =
          result.status === "invalid"
            ? mapFolderReason(result.reason)
            : "unreadable";
        setAddressError(reason);
        return;
      }
      if (!current.openInPane(paneId, result.path, "replace")) {
        // 校验成功后仍失败：只可能是窗格/标签已消失，保留输入，不伪造导航。
        setAddressError("open-failed");
        return;
      }
      setPathEdit(null);
      setAddressError(null);
      setSuggestDismissed(false);
    } catch {
      if (token !== addressEditTokenRef.current) return;
      setAddressError("unreadable");
    } finally {
      if (token === addressEditTokenRef.current) {
        addressPendingRef.current = false;
        setAddressPending(false);
      }
    }
  }, [
    addressEditTokenRef,
    addressPendingRef,
    closeAddressEdit,
    dirPath,
    paneId,
    pathEdit,
    runAddressTerminal,
    setAddressError,
    setAddressPending,
    setPathEdit,
    setSuggestDismissed,
    store,
  ]);

  return { runAddressTerminal, submitAddressInput };
}
