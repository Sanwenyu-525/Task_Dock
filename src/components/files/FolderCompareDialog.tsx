//! 文件夹对比：两层可解释差异 + 用户显式哈希 + 确认后才复制（默认不删除）。

import { useEffect, useMemo, useRef, useState } from "react";
import { Checkbox, Dialog, Select } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import { fsHashFiles, type FsHashEntry, type FsOpReport } from "../../lib/bridge";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import {
  applyHashesByPath,
  compareFolders,
  hashTargets,
  type CompareItem,
  type CompareStatus,
} from "../../lib/filesWorkspace/folderCompare";
import { errorMessage } from "../../lib/errors";
import { previewFileOperation, shouldPreviewTransfer } from "../../lib/filesWorkspace/operationPreview";

export interface CompareTarget {
  paneId: string;
  label: string;
  dir: string;
}

export interface CompareRequest {
  sourceDir: string;
  sourceLabel: string;
  targets: CompareTarget[];
}

type CopySelection = { leftToRight: string[]; rightToLeft: string[]; sourceDir: string; targetDir: string; targetPaneId: string };
type CopyPreview = { selection: CopySelection; seq: number; items: number; files: number; dirs: number; bytes: number };

interface Props {
  request: CompareRequest | null;
  onClose: () => void;
  onCopy: (paths: string[], targetDir: string) => Promise<FsOpReport | null>;
}

const STATUS_KEY = {
  leftOnly: "fw.compare.status.leftOnly",
  rightOnly: "fw.compare.status.rightOnly",
  caseConflict: "fw.compare.status.caseConflict",
  kindDiff: "fw.compare.status.kindDiff",
  sizeDiff: "fw.compare.status.sizeDiff",
  timeDiff: "fw.compare.status.timeDiff",
  metadataUnknown: "fw.compare.status.metadataUnknown",
  contentSame: "fw.compare.status.contentSame",
  contentDiff: "fw.compare.status.contentDiff",
  same: "fw.compare.status.same",
  dirUnchecked: "fw.compare.status.dirUnchecked",
  dirSame: "fw.compare.status.dirSame",
  dirDiff: "fw.compare.status.dirDiff",
  dirPartial: "fw.compare.status.dirPartial",
} as const satisfies Record<CompareStatus, string>;

export default function FolderCompareDialog({ request, onClose, onCopy }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [targetPaneId, setTargetPaneId] = useState("");
  const [scanLimit, setScanLimit] = useState<Awaited<ReturnType<typeof compareFolders>>["limit"]>(null);
  const [complete, setComplete] = useState(true);
  const [failedDirs, setFailedDirs] = useState(0);
  const [depth, setDepth] = useState("0");
  const [progress, setProgress] = useState<{ dirsVisited: number; filesScanned: number } | null>(null);
  const [items, setItems] = useState<CompareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [hashRunning, setHashRunning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<CopySelection | null>(null);
  const [copyPreview, setCopyPreview] = useState<CopyPreview | null>(null);
  const copyLock = useRef(false);
  const [copying, setCopying] = useState(false);

  const target = request?.targets.find((item) => item.paneId === targetPaneId) ?? request?.targets[0] ?? null;
  const loadSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!request) return;
    loadSeq.current += 1;
    setTargetPaneId(request.targets[0]?.paneId ?? "");
    setDepth("0");
    setSelected(new Set());
    setConfirm(null);
  }, [request]);

  useEffect(() => {
    // 切换右侧目标时，旧目标的选中项与确认内容不能继续生效；同时让在途
    // 目录读取晚到的结果失效，避免旧结果覆盖新目标。
    loadSeq.current += 1;
    abortRef.current?.abort();
    setSelected(new Set());
    setConfirm(null);
  }, [target?.paneId]);

  const reload = async () => {
    if (!request || !target) return;
    const seq = ++loadSeq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setHashRunning(false);
    setProgress(null);
    setFailedDirs(0);
    try {
      const result = await compareFolders(request.sourceDir, target.dir, {
        maxDepth: Number(depth),
        signal: controller.signal,
        onProgress: (next) => {
          if (seq === loadSeq.current && !controller.signal.aborted) setProgress(next);
        },
      });
      if (seq !== loadSeq.current) return;
      setItems(result.items);
      setComplete(result.complete);
      setScanLimit(result.limit);
      setFailedDirs(result.failedDirs);
      setSelected((current) => {
        if (result.complete) return current;
        // 结果不完整时，未加载的目录不能证明“仅一侧存在”，禁用所有差异选择。
        return new Set();
      });
    } catch (e) {
      if (seq !== loadSeq.current) return;
      if ((e as { name?: string }).name !== "AbortError") {
        showToast(errorMessage(e), { kind: "error" });
        setItems([]);
        setComplete(false);
        setScanLimit(null);
      }
    } finally {
      if (seq === loadSeq.current) {
        setLoading(false);
        abortRef.current = null;
      }
    }
    return seq;
  };

  useEffect(() => {
    void reload();
    return () => {
      loadSeq.current += 1;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, target?.paneId, target?.dir, depth]);

  const counts = useMemo(() => {
    const result: Record<CompareStatus, number> = {
      leftOnly: 0,
      rightOnly: 0,
      caseConflict: 0,
      kindDiff: 0,
      sizeDiff: 0,
      timeDiff: 0,
      metadataUnknown: 0,
      contentSame: 0,
      contentDiff: 0,
      same: 0,
      dirUnchecked: 0,
      dirSame: 0,
      dirDiff: 0,
      dirPartial: 0,
    };
    for (const item of items) result[item.status] += 1;
    return result;
  }, [items]);

  const hashedPairs = items.filter(
    (item) =>
      item.left?.kind === "file" &&
      item.right?.kind === "file" &&
      (item.status === "contentSame" || item.status === "contentDiff"),
  ).length;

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
        const refreshSeq = await reload();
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
        const refreshSeq = await reload();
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

  const runHash = async () => {
    if (!request || !target || hashRunning || loading || !complete) return;
    const targets = hashTargets(items, request.sourceDir, target.dir);
    if (!targets.length) {
      showToast(t("fw.compare.noHashTargets"), { kind: "info" });
      return;
    }
    const seq = loadSeq.current;
    setHashRunning(true);
    try {
      const hashes: FsHashEntry[] = [];
      for (let index = 0; index < targets.length; index += 100) {
        hashes.push(...(await fsHashFiles(targets.slice(index, index + 100))));
        if (seq !== loadSeq.current) return;
      }
      const updated = applyHashesByPath(items, request.sourceDir, target.dir, hashes);
      const verified = updated.filter((item, index) => items[index].canHash && !item.canHash).length;
      const unverified = targets.length / 2 - verified;
      setItems(updated);
      if (unverified > 0) {
        showToast(t("fw.compare.hashPartial", { verified, unverified }), { kind: "warning" });
      } else {
        showToast(t("fw.compare.hashDone", { count: verified }), { kind: "success" });
      }
    } catch (e) {
      if (seq === loadSeq.current) showToast(errorMessage(e), { kind: "error" });
    } finally {
      if (seq === loadSeq.current) setHashRunning(false);
    }
  };

  const cancelScan = () => {
    loadSeq.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setComplete(false);
    setScanLimit(null);
    setItems([]);
    showToast(t("fw.compare.cancelled"), { kind: "info" });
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
          <button type="button" className="btn" disabled={hashRunning || loading || !complete} onClick={() => void runHash()}>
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
      <div className="fw-compare-panes">
        <div className="fw-compare-pane">
          <span className="fw-compare-label">{t("fw.compare.left")}</span>
          <span className="fw-compare-name">{request.sourceLabel}</span>
          <span className="fw-compare-path" title={request.sourceDir}>
            {request.sourceDir}
          </span>
        </div>
        <div className="fw-compare-pane">
          <span className="fw-compare-label">{t("fw.compare.right")}</span>
          <div className="fw-compare-targets">
            {request.targets.map((item) => (
              <button
                key={item.paneId}
                type="button"
                className={`fw-compare-target${target?.paneId === item.paneId ? " is-active" : ""}`}
                onClick={() => setTargetPaneId(item.paneId)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="fw-compare-depth">
            <span>{t("fw.compare.depth")}</span>
            <Select
              value={depth}
              options={depthOptions}
              onChange={setDepth}
              ariaLabel={t("fw.compare.depth")}
              size="sm"
            />
          </div>
          <span className="fw-compare-path" title={target?.dir}>
            {target?.dir}
          </span>
        </div>
      </div>

      <div className="fw-compare-stats" role="status">
        {!loading && (["leftOnly", "rightOnly", "caseConflict", "kindDiff", "sizeDiff", "timeDiff", "metadataUnknown", "contentSame", "contentDiff", "same", "dirUnchecked", "dirSame", "dirDiff", "dirPartial"] as CompareStatus[]).map(
          (status) =>
            counts[status] > 0 && (
              <span key={status} className={`fw-compare-stat is-${status}`}>
                {t(STATUS_KEY[status])} {counts[status]}
              </span>
            ),
        )}
        {progress && loading && (
          <span className="fw-compare-stat is-progress">
            {t("fw.compare.progress", { dirs: progress.dirsVisited, files: progress.filesScanned })}
          </span>
        )}
        {!loading && hashedPairs > 0 && (
          <span className="fw-compare-stat is-hashed">{t("fw.compare.hashedPairs", { count: hashedPairs })}</span>
        )}
      </div>

      {!complete && !loading && (
        <p className="fw-template-hint fw-compare-incomplete" role="alert">
          {t(scanLimit === "caseConflict" ? "fw.compare.caseConflict" : "fw.compare.incomplete")}
          {failedDirs > 0 ? ` · ${t("fw.compare.failedDirs", { count: failedDirs })}` : ""}
          {scanLimit === "budget" ? ` · ${t("fw.compare.truncated")}` : ""}
        </p>
      )}
      <p className="fw-template-hint">{t("fw.compare.safeCopyHint")}</p>

      {loading ? (
        <p className="fw-compare-empty">{t("fw.compare.loading")}</p>
      ) : items.length === 0 ? (
        complete ? <p className="fw-compare-empty">{t("fw.compare.empty")}</p> : null
      ) : (
        <div className="fw-compare-table" role="table" aria-label={t("fw.compare.tableAria")}>
          <div className="fw-compare-row is-head" role="row">
            <span role="columnheader" aria-label={t("fw.compare.select")} />
            <span role="columnheader">{t("fw.compare.columnName")}</span>
            <span role="columnheader">{t("fw.compare.columnStatus")}</span>
            <span role="columnheader">{t("fw.compare.columnLeft")}</span>
            <span role="columnheader">{t("fw.compare.columnRight")}</span>
          </div>
          {items.map((item) => {
            const selectable = complete && (item.status === "leftOnly" || item.status === "rightOnly");
            return (
              <div key={item.name} className={`fw-compare-row is-${item.status}`} role="row">
                <span role="cell">
                  {selectable ? (
                    <Checkbox
                      checked={selected.has(item.name)}
                      ariaLabel={t("fw.compare.selectItem", { name: item.name })}
                      onChange={(checked) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(item.name);
                          else next.delete(item.name);
                          return next;
                        })
                      }
                    />
                  ) : null}
                </span>
                <span className="fw-compare-name-cell" role="cell" title={item.detail ?? item.name}>
                  {item.name}
                  {item.detail && item.detail !== item.name ? (
                    <span className="fw-compare-detail"> · {item.detail}</span>
                  ) : null}
                </span>
                <span className="fw-compare-status" role="cell">
                  <span className={`fw-compare-dot is-${item.status}`} aria-hidden="true" />
                  {t(STATUS_KEY[item.status])}
                </span>
                <span className="fw-compare-size" role="cell">
                  {item.left ? formatSize(item.left.size) : "—"}
                </span>
                <span className="fw-compare-size" role="cell">
                  {item.right ? formatSize(item.right.size) : "—"}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {confirm && (
        <div className="fw-compare-confirm" role="alert">
          <p>
            {t("fw.compare.confirmBody", {
              left: confirm.leftToRight.length,
              right: confirm.rightToLeft.length,
            })}
          </p>
          {!copying && !loading && copySelectionChanged && <p>{t("fw.compare.copySelectionChanged")}</p>}
          {approvedPreview && <p>{t("fw.opPreview.willCopy", {
            items: approvedPreview.items,
            files: approvedPreview.files,
            dirs: approvedPreview.dirs,
            size: formatSize(approvedPreview.bytes),
          })}</p>}
          <div className="fw-compare-confirm-actions">
            <button type="button" className="btn primary" onClick={() => void executeCopy()} disabled={!matchesCopyContext || copying || loading || !complete || copySelectionChanged}>
              {copying ? t("fw.compare.copying") : t(needsCopyPreview && !approvedPreview ? "fw.opPreview.title" : "fw.compare.confirmCopy")}
            </button>
            <button type="button" className="btn" onClick={() => setConfirm(null)} disabled={copying}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
