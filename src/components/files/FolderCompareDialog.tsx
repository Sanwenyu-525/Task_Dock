//! 文件夹对比：两层可解释差异 + 用户显式哈希 + 确认后才复制（默认不删除）。

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import type { FsOpReport } from "../../lib/bridge";
import { useFolderCompareScan } from "./useFolderCompareScan";
import FolderCompareConfirm from "./FolderCompareConfirm";
import FolderCompareSummary from "./FolderCompareSummary";
import FolderCompareTable from "./FolderCompareTable";
import FolderCompareTargets from "./FolderCompareTargets";
import type { CompareRequest, CopyPreview, CopySelection } from "./folderCompareTypes";
import { errorMessage } from "../../lib/errors";
import { previewFileOperation, shouldPreviewTransfer } from "../../lib/filesWorkspace/operationPreview";

export type { CompareRequest, CompareTarget, CopyPreview, CopySelection } from "./folderCompareTypes";

interface Props {
  request: CompareRequest | null;
  onClose: () => void;
  onCopy: (paths: string[], targetDir: string) => Promise<FsOpReport | null>;
}

export default function FolderCompareDialog({ request, onClose, onCopy }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [targetPaneId, setTargetPaneId] = useState("");
  const [depth, setDepth] = useState("0");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<CopySelection | null>(null);
  const [copyPreview, setCopyPreview] = useState<CopyPreview | null>(null);
  const copyLock = useRef(false);
  const [copying, setCopying] = useState(false);
  const {
    items,
    complete,
    scanLimit,
    failedDirs,
    loading,
    progress,
    hashRunning,
    counts,
    hashedPairs,
    seq: loadSeq,
    bumpSeq,
    abortScan,
    reload,
    runHash,
    cancelScan,
  } = useFolderCompareScan({ onIncomplete: () => setSelected(new Set()) });
  const target = request?.targets.find((item) => item.paneId === targetPaneId) ?? request?.targets[0] ?? null;

  useEffect(() => {
    if (!request) return;
    bumpSeq();
    setTargetPaneId(request.targets[0]?.paneId ?? "");
    setDepth("0");
    setSelected(new Set());
    setConfirm(null);
  }, [request]);

  useEffect(() => {
    // 切换右侧目标时，旧目标的选中项与确认内容不能继续生效；同时让在途
    // 目录读取晚到的结果失效，避免旧结果覆盖新目标。
    bumpSeq();
    abortScan();
    setSelected(new Set());
    setConfirm(null);
  }, [target?.paneId]);
  useEffect(() => {
    void reload(request?.sourceDir ?? "", target?.dir ?? "", Number(depth));
    return () => {
      bumpSeq();
      abortScan();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, target?.paneId, target?.dir, depth]);

  const prepare = () => {
    if (!request || !target) return;
    if (!complete) {
      showToast(t("fw.compare.incomplete"), { kind: "warning" });
      return;
    }
    const leftToRight: string[] = [];
    const rightToLeft: string[] = [];
    for (const item of items) {
      if (!selected.has(item.name)) continue;
      if (item.status === "leftOnly" && item.left) leftToRight.push(item.left.name);
      if (item.status === "rightOnly" && item.right) rightToLeft.push(item.right.name);
    }
    if (!leftToRight.length && !rightToLeft.length) {
      showToast(t("fw.compare.nothingSelected"), { kind: "warning" });
      return;
    }
    setConfirm({ leftToRight, rightToLeft, sourceDir: request.sourceDir, targetDir: target.dir, targetPaneId: target.paneId });
  };

  type DirectionResult = {
    ok: number;
    failedNames: string[];
    failed: number;
    partial: number;
    skipped: number;
    error: string | null;
    additionalUnconfirmed?: boolean;
  };

  const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

  const copyDirection = async (
    names: string[],
    paths: string[],
    targetDir: string,
  ): Promise<DirectionResult> => {
    if (!names.length) return { ok: 0, failedNames: [], failed: 0, partial: 0, skipped: 0, error: null };
    let report: FsOpReport | null;
    try {
      report = await onCopy(paths, targetDir);
    } catch (e) {
      return { ok: 0, failedNames: names, failed: 0, partial: 0, skipped: 0, error: errorMessage(e) };
    }
    if (!report) {
      return {
        ok: 0,
        failedNames: names,
        failed: 0,
        partial: 0,
        skipped: 0,
        error: t("fw.compare.copyNotConfirmed"),
      };
    }
    const entries = report.entries ?? [];
    const badCount = report.failed + report.partial + report.skipped;
    // Aggregate-only reports can prove success only when they cover the whole direction.
    if (entries.length === 0 && badCount === 0 && report.ok !== names.length) {
      return {
        ok: 0,
        failedNames: names,
        failed: 0,
        partial: 0,
        skipped: 0,
        error: t("fw.compare.copyNotConfirmed"),
      };
    }
    let unconfirmed = false;
    const matched = { ok: 0, failed: 0, partial: 0, skipped: 0 };
    const failedNames = names.filter((name) => {
      const entry = entries.find((item) => baseName(item.source).toLocaleLowerCase() === name.toLocaleLowerCase());
      if (entry) {
        matched[entry.status]++;
        return entry.status !== "ok";
      }
      // A missing row is only confirmed by a complete success aggregate for this direction.
      if (badCount > 0) return true;
      if (report.ok === names.length) return false;
      unconfirmed = true;
      return true;
    });
    // Do not call unmatched rows missing when the aggregate can account for them.
    const covered = Math.max(matched.ok, report.ok) + Math.max(matched.failed, report.failed)
      + Math.max(matched.partial, report.partial) + Math.max(matched.skipped, report.skipped);
    return {
      ok: report.ok,
      failedNames,
      failed: report.failed,
      partial: report.partial,
      skipped: report.skipped,
      error: unconfirmed ? t("fw.compare.copyNotConfirmed") : null,
      additionalUnconfirmed: badCount > 0 && covered < names.length,
    };
  };

  // A complete rescan can still remove or reverse a previously selectable difference.
  const copySelectionChanged = useMemo(() => {
    if (!confirm || !complete) return false;
    const left = new Set<string>(), right = new Set<string>();
    for (const item of items) {
      if (item.status === "leftOnly" && item.left) left.add(item.left.name);
      if (item.status === "rightOnly" && item.right) right.add(item.right.name);
    }
    return confirm.leftToRight.some((name) => !left.has(name))
      || confirm.rightToLeft.some((name) => !right.has(name));
  }, [confirm, complete, items]);

  // A one-sided folder has no paired subtree to scan during comparison.
  const needsCopyPreview = confirm !== null && (
    shouldPreviewTransfer(confirm.leftToRight.length + confirm.rightToLeft.length, "copy") ||
    items.some((item) =>
      (item.status === "leftOnly" && item.left?.kind === "dir" && confirm.leftToRight.includes(item.left.name)) ||
      (item.status === "rightOnly" && item.right?.kind === "dir" && confirm.rightToLeft.includes(item.right.name))
    )
  );
  // Compare paths directly, not only via effects that invalidate the scan after rendering.
  const matchesCopyContext = !!confirm && confirm.sourceDir === request?.sourceDir
    && confirm.targetDir === target?.dir && confirm.targetPaneId === target?.paneId;
  const approvedPreview = matchesCopyContext && copyPreview && copyPreview.selection === confirm && copyPreview.seq === loadSeq.current
    ? copyPreview : null;

  const executeCopy = async () => {
    if (!request || !target || !confirm || !matchesCopyContext || copyLock.current || loading || !complete || copySelectionChanged) return;
    const sep = request.sourceDir.includes("\\") ? "\\" : "/";
    const leftPaths = confirm.leftToRight.map((name) => `${request.sourceDir.replace(/[\\/]$/, "")}${sep}${name}`);
    const rightPaths = confirm.rightToLeft.map((name) => `${target.dir.replace(/[\\/]$/, "")}${sep}${name}`);
    const copySeq = loadSeq.current;
    copyLock.current = true;
    setCopying(true);
    try {
      if (needsCopyPreview && !approvedPreview) {
        const summary: CopyPreview = { selection: confirm, seq: copySeq, items: 0, files: 0, dirs: 0, bytes: 0 };
        for (const [paths, targetDir] of [[leftPaths, target.dir], [rightPaths, request.sourceDir]] as const) {
          if (!paths.length) continue;
          const report = await previewFileOperation({ paths, targetDir, effect: "copy" });
          if (copySeq !== loadSeq.current) return;
          // The comparison copy must not silently omit a selected item.
          if (!report.complete || report.inaccessible.length > 0) {
            showToast(t("fw.opPreview.incomplete"), { kind: "warning" });
            return;
          }
          summary.items += report.items;
          summary.files += report.files;
          summary.dirs += report.dirs;
          summary.bytes += report.bytes;
        }
        setCopyPreview(summary);
        return;
      }
      setCopyPreview(null);
      const left = await copyDirection(confirm.leftToRight, leftPaths, target.dir);
      // Do not start the remaining copy if the active comparison changed while waiting.
      if (copySeq !== loadSeq.current) return;
      const right = await copyDirection(confirm.rightToLeft, rightPaths, request.sourceDir);
      // Completed jobs stay completed; only their updates to a superseded comparison are ignored.
      if (copySeq !== loadSeq.current) return;
      const failedNames = [...left.failedNames, ...right.failedNames];
      const error = left.error ?? right.error;
      if (failedNames.length === 0) {
        setConfirm(null);
        setSelected(new Set());
        const refreshSeq = await reload(request.sourceDir, target.dir, Number(depth));
        if (refreshSeq !== loadSeq.current) return;
        showToast(t("fw.compare.copyDone", { count: left.ok + right.ok }), { kind: "success" });
      } else {
        // 部分/失败/跳过都保留在确认区与勾选中；不能因为另一方向成功就整体清空。
        setConfirm({
          ...confirm,
          leftToRight: left.failedNames,
          rightToLeft: right.failedNames,
        });
        setSelected(new Set(failedNames));
        const refreshSeq = await reload(request.sourceDir, target.dir, Number(depth));
        if (refreshSeq !== loadSeq.current) return;
        if (error) {
          showToast(t("fw.compare.copyFailed", { error }), { kind: "error" });
        } else {
          const summary = t("fw.compare.copyPartial", {
            ok: left.ok + right.ok,
            failed: left.failed + right.failed,
            partial: left.partial + right.partial,
            skipped: left.skipped + right.skipped,
          });
          const hasUnconfirmed = left.additionalUnconfirmed || right.additionalUnconfirmed;
          showToast(
            hasUnconfirmed ? `${summary} ${t("fw.compare.copyNotConfirmed")}` : summary,
            { kind: hasUnconfirmed || left.failed + right.failed + left.partial + right.partial > 0 ? "error" : "warning" },
          );
        }
      }
    } catch (e) {
      if (copySeq === loadSeq.current) showToast(errorMessage(e), { kind: "error" });
    } finally {
      copyLock.current = false;
      setCopying(false);
    }
  };


  const depthOptions = ["0", "1", "2", "3", "4"].map((value) => ({
    value,
    label: value === "0" ? t("fw.compare.depthCurrent") : t("fw.compare.depthN", { count: value }),
  }));

  if (!request) return null;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("fw.compare.title")}
      size="lg"
      ariaLabel={t("fw.compare.title")}
      footer={
        <>
          {loading && (
            <button type="button" className="btn" onClick={cancelScan}>
              {t("fw.compare.cancelScan")}
            </button>
          )}
          <button type="button" className="btn" disabled={hashRunning || loading || !complete} onClick={() => void runHash(request?.sourceDir ?? "", target?.dir ?? "")}>
            {hashRunning ? t("fw.compare.hashing") : t("fw.compare.hashAction")}
          </button>
          <button type="button" className="btn primary" disabled={!selected.size || copying || loading || !complete} onClick={prepare}>
            {t("fw.compare.copySelected", { count: selected.size })}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <FolderCompareTargets
        request={request}
        target={target}
        depth={depth}
        depthOptions={depthOptions}
        onSelectTarget={setTargetPaneId}
        onDepthChange={setDepth}
      />

      <FolderCompareSummary
        counts={counts}
        loading={loading}
        progress={progress}
        hashedPairs={hashedPairs}
        complete={complete}
        scanLimit={scanLimit}
        failedDirs={failedDirs}
      />

      <FolderCompareTable
        loading={loading}
        complete={complete}
        items={items}
        selected={selected}
        onToggleItem={(name, checked) =>
          setSelected((current) => {
            const next = new Set(current);
            if (checked) next.add(name);
            else next.delete(name);
            return next;
          })
        }
      />

      {confirm && (
        <FolderCompareConfirm
          confirm={confirm}
          copying={copying}
          loading={loading}
          complete={complete}
          copySelectionChanged={copySelectionChanged}
          approvedPreview={approvedPreview}
          needsCopyPreview={needsCopyPreview}
          matchesCopyContext={matchesCopyContext}
          onExecuteCopy={() => void executeCopy()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </Dialog>
  );
}
