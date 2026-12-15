//! 逐项粘贴面板：显式选择目标窗口 → 逐条写入剪贴板并发送 Ctrl+V。
//! 只报告「粘贴动作已发送」，目标应用是否接收由后端如实说明，前端不推断成功。
//!
//! 拆分说明：本文件只保留状态与编排骨架（目标选择与写入编排、数据获取、订阅/恢复流程），
//! 展示区块拆为同目录子组件：
//! - `PastePanel.HelpIntro.tsx`：说明提示与可展开操作说明；
//! - `PastePanel.RecoveryBar.tsx`：其他分组冲突警告与多可恢复任务选择；
//! - `PastePanel.TargetList.tsx`：目标窗口单选列表；
//! - `PastePanel.JobCard.tsx`：任务进度、逐项状态 chip 与不确定项处置卡片；
//! - `PastePanel.ts`：纯计算、展示常量与类型（不发起 IPC、不订阅事件）。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Play } from "lucide-react";
import Spinner from "../ui/Spinner";
import {
  clipboardFocusTarget,
  clipboardPasteCancel,
  clipboardPasteGroup,
  clipboardPasteItems,
  clipboardPasteJob,
  clipboardPastePrecheck,
  clipboardPasteResolveUncertain,
  clipboardPasteResume,
  clipboardVisibleTargets,
  onClipboardPaste,
  type PasteJob,
  type PasteTarget,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { createSubscriptionScope } from "../../lib/subscriptions";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { useRovingRadioGroup } from "../ui/radioGroup";
import PastePanelHelpIntro from "./PastePanel.HelpIntro";
import PastePanelJobCard from "./PastePanel.JobCard";
import PastePanelRecoveryBar from "./PastePanel.RecoveryBar";
import PastePanelTargetList from "./PastePanel.TargetList";
import { usePanelInit } from "./PastePanel.usePanelInit";
import { type BusyKind, type JobState } from "./PastePanel.helpers";

export default function PastePanel({
  groupId,
  groupName,
  itemIds,
  onBack,
}: {
  /** 分组模式：粘贴整个分组（与 itemIds 二选一） */
  groupId?: string;
  groupName?: string;
  /** 多选模式：按传入顺序逐项粘贴，不依赖永久分组 */
  itemIds?: string[];
  onBack: () => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const showToast = useUiStore((s) => s.showToast);
  const [targets, setTargets] = useState<PasteTarget[] | null>(null);
  /** 窗口枚举失败：不能把失败当成「没有可见窗口」，否则会误导用户去刷新而不是重试 */
  const [targetsError, setTargetsError] = useState<string | null>(null);
  /** 分组逐项顺序读取失败：非关键，允许降级但不冒充「没有条目」 */
  const [orderError, setOrderError] = useState<string | null>(null);
  /**
   * 选中目标必须同时记录 HWND + PID：HWND 会被系统复用，
   * 只记句柄可能在执行时把按键发到另一个进程。
   */
  const [selected, setSelected] = useState<{ hwnd: number; pid: number } | null>(null);
  const [job, setJob] = useState<JobState | null>(null);
  const [otherJob, setOtherJob] = useState<JobState | null>(null);
  const [busy, setBusy] = useState<BusyKind>(null);
  /** 正在跳转的 HWND（防连点；同一时间只允许一次跳转） */
  const [jumping, setJumping] = useState<number | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  /** 当前任务的 jobId；用于在 setJob 提交前识别属于本任务的事件（旧任务事件仍被忽略） */
  const jobIdRef = useRef<string | null>(null);
  /** 逐项状态的展示顺序：历史任务由数据库 position 重建；无历史依据时才退回当前选择顺序 */
  const [orderIds, setOrderIds] = useState<string[]>([]);
  /** 顺序来源：history = 数据库持久化行；current = 当前页面选择兜底 */
  const [orderSource, setOrderSource] = useState<"current" | "history">("current");
  const orderSourceRef = useRef<"current" | "history">("current");
  /** 同范围（分组/多选）内可恢复的历史任务；多于一个时必须由用户明确选择 */
  const [resumableJobs, setResumableJobs] = useState<PasteJob[]>([]);
  const groupMode = !!groupId;
  /** 只有标题真的被截断时才挂 data-tip，避免悬停任意卡片都弹提示遮挡其他行。 */
  const listRef = useRef<HTMLDivElement>(null);
  const [truncatedTitles, setTruncatedTitles] = useState<Set<number>>(new Set());
  /** 粘贴目标单选组：复用 listRef，单 Tab 停靠 + 方向键切换选中。 */
  const targetRadio = useRovingRadioGroup<HTMLDivElement>(listRef);

  useLayoutEffect(() => {
    const measure = () => {
      const list = listRef.current;
      if (!list) return;
      const next = new Set<number>();
      list.querySelectorAll<HTMLElement>("[data-target-hwnd]").forEach((row) => {
        const title = row.querySelector<HTMLElement>(".clip-target-title");
        if (title && title.scrollWidth > title.clientWidth + 1) {
          next.add(Number(row.dataset.targetHwnd));
        }
      });
      setTruncatedTitles((prev) =>
        prev.size === next.size && Array.from(next).every((v) => prev.has(v)) ? prev : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [targets]);

  async function loadTargets() {
    setBusy("refresh");
    try {
      const list = await clipboardVisibleTargets();
      setTargets(list);
      setTargetsError(null);
      // 不自动选第一个窗口；只保留仍然存在且 PID 一致的选择，其余要求用户重新选择。
      setSelected((cur) => {
        if (!cur) return null;
        const hit = list.find((t) => t.hwnd === cur.hwnd);
        return hit && hit.pid === cur.pid ? { hwnd: hit.hwnd, pid: hit.pid } : null;
      });
    } catch (e) {
      // 保留上次结果，明确标记失败；不再伪装成空列表
      setTargetsError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const { loadHistoryJob } = usePanelInit({
    groupMode,
    groupId,
    itemIds,
    showToast,
    jobIdRef,
    orderSourceRef,
    setJob,
    setOtherJob,
    setOrderIds,
    setOrderSource,
    setOrderError,
    setResumableJobs,
    reloadTargets: loadTargets,
  });

  /** 多任务列表里用户明确选择某个可恢复任务后载入。 */
  async function onPickResumable(j: PasteJob) {
    setBusy("refresh");
    try {
      setResumableJobs([]);
      await loadHistoryJob(j);
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    const scope = createSubscriptionScope();
    scope.add(onClipboardPaste((e) => {
      setJob((prev) => {
        // 只接受当前任务的事件：旧任务事件不得覆盖新任务。
        const isMine = prev ? prev.id === e.jobId : jobIdRef.current === e.jobId;
        if (!isMine) return prev;
        const base = prev ?? {
          id: e.jobId,
          groupId: groupMode ? groupId ?? "" : "",
          status: e.status,
          sent: e.sent,
          total: e.total,
          pending: e.pending,
          itemStates: {},
        };
        // 启动竞态：任务可能在 setJob 提交前就完成，此时事件先到也要接住。
        jobIdRef.current = e.jobId;
        return {
          ...base,
          status: e.status,
          sent: e.sent,
          total: e.total,
          pending: e.pending,
          message: e.message ?? base.message,
          restored: e.restored ?? base.restored,
          itemState: e.itemState ?? base.itemState,
          confirmed: e.confirmed ?? base.confirmed,
          unverified: e.unverified ?? base.unverified,
          uncertain: e.uncertain ?? base.uncertain,
          pauseReason: e.pauseReason ?? base.pauseReason,
          reasonCode: e.reasonCode ?? base.reasonCode,
          itemStates:
            e.itemId && e.itemState
              ? { ...base.itemStates, [e.itemId]: e.itemState }
              : base.itemStates,
        };
      });
      setOtherJob((prev) =>
        prev && prev.id === e.jobId
          ? { ...prev, status: e.status, sent: e.sent, total: e.total, pending: e.pending, message: e.message }
          : prev,
      );
    }));
    return () => scope.dispose();
  }, []);

  async function onStart() {
    if (!selected) return;
    if (!groupMode && (!itemIds || itemIds.length === 0)) return;
    setBusy("start");
    try {
      const target = await clipboardPastePrecheck(selected.hwnd, selected.pid);
      const r = groupMode
        ? await clipboardPasteGroup(groupId, selected.hwnd, selected.pid)
        : await clipboardPasteItems(selected.hwnd, selected.pid, itemIds!);
      // 先建立 jobId 关联，再主动拉一次最新状态：任务可能已经完成，
      // 实时事件也可能早于本次 setJob 到达。
      jobIdRef.current = r.job_id;
      setJob({
        id: r.job_id,
        groupId: groupMode ? groupId! : "",
        status: "running",
        sent: 0,
        total: r.total,
        pending: r.total,
        targetTitle: target.title,
        itemStates: {},
      });
      const fresh = await clipboardPasteJob(r.job_id).catch((e) => {
        // 任务已开始，状态读取失败只影响进度展示，不能让用户以为没开始
        showToast(`粘贴已开始，但状态读取失败：${errorMessage(e)}`, { kind: "warning" });
        return null;
      });
      if (fresh) {
        setJob((prev) =>
          prev && prev.id === r.job_id
            ? {
                ...prev,
                status: fresh.status,
                sent: fresh.sent,
                total: fresh.total,
                pending: fresh.remaining_items.length,
                message: fresh.message ?? prev.message,
                restored: fresh.restored ?? prev.restored,
                targetTitle: fresh.target_title ?? prev.targetTitle,
              }
            : prev,
        );
      }
      showToast(`开始逐项粘贴到「${target.title}」（间隔 ${r.interval_ms} ms）`, { kind: "info" });
    } catch (e) {
      showToast(`无法开始粘贴：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onCancel(j: JobState) {
    setBusy("cancel");
    try {
      await clipboardPasteCancel(j.id);
      showToast("已请求取消：当前步骤结束后停止", { kind: "info" });
    } catch (e) {
      showToast(`取消失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function onResume() {
    if (!job || !selected) return;
    setBusy("resume");
    try {
      await clipboardPastePrecheck(selected.hwnd, selected.pid);
      const r = await clipboardPasteResume(job.id, selected.hwnd, selected.pid);
      jobIdRef.current = r.job_id;
      setJob((prev) =>
        prev
          ? {
              ...prev,
              status: "running",
              total: r.total,
              pending: r.total,
            }
          : prev,
      );
      // 快速完成时同样以主动拉取为准，避免停留在「进行中」。
      const fresh = await clipboardPasteJob(r.job_id).catch((e) => {
        showToast(`继续粘贴已开始，但状态读取失败：${errorMessage(e)}`, { kind: "warning" });
        return null;
      });
      if (fresh) {
        setJob((prev) =>
          prev && prev.id === r.job_id
            ? {
                ...prev,
                status: fresh.status,
                sent: fresh.sent,
                total: fresh.total,
                pending: fresh.remaining_items.length,
                message: fresh.message ?? prev.message,
                restored: fresh.restored ?? prev.restored,
              }
            : prev,
        );
      }
      showToast(`继续粘贴剩余项（${r.total} 项）`, { kind: "info" });
    } catch (e) {
      showToast(`继续失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /**
   * 处置结果不确定项：必须由用户明确选择「已收到」或「没收到，重发」。
   * jobId/itemId 都绑定被展示的历史任务与历史条目，不混用当前页面选择。
   */
  async function onResolveUncertain(jobId: string, itemId: string, action: "received" | "resend") {
    setBusy("resume");
    try {
      await clipboardPasteResolveUncertain(jobId, itemId, action);
      const fresh = await clipboardPasteJob(jobId).catch(() => null);
      if (fresh) {
        setJob((prev) =>
          prev && prev.id === fresh.id
            ? {
                ...prev,
                status: fresh.status,
                sent: fresh.sent,
                pending: fresh.remaining_items.length,
                uncertain: fresh.uncertain_items.length,
                itemStates: {
                  ...prev.itemStates,
                  [itemId]: action === "received" ? "confirmed" : "pending",
                },
              }
            : prev,
        );
      }
      showToast(
        action === "received" ? "已标记为收到" : "已排入重发，请点击「继续」发送",
        { kind: "info" },
      );
    } catch (e) {
      showToast(`处置失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /** 跳转：选中 + 后端校验 HWND/PID/权限 → 激活。只切换窗口，不写剪贴板、不发送按键。 */
  async function onJump(t: PasteTarget) {
    if (running || jumping !== null) return;
    setSelected({ hwnd: t.hwnd, pid: t.pid });
    setJumping(t.hwnd);
    try {
      await clipboardFocusTarget(t.hwnd, t.pid);
      showToast(`已切换到「${t.title || "目标窗口"}」`, { kind: "info" });
    } catch (e) {
      showToast(`无法跳转：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setJumping(null);
    }
  }

  const intervals = {
    text: settings?.clipboard_paste_interval_ms ?? 350,
    html: settings?.clipboard_paste_interval_html_ms ?? 600,
    image: settings?.clipboard_paste_interval_image_ms ?? 1200,
    files: settings?.clipboard_paste_interval_files_ms ?? 900,
  };
  const running = job?.status === "running";

  return (
    <div className="clip-detail clip-paste">
      <div className="clip-detail-head">
        <button className="icon-btn sm" onClick={onBack} data-tip="返回" aria-label="返回分组详情">
          <ArrowLeft size={13} />
        </button>
        <span>逐项粘贴 · {groupName ?? `所选 ${itemIds?.length ?? 0} 项`}</span>
      </div>

      <div className="clip-detail-body">
        <PastePanelHelpIntro
          showHelp={showHelp}
          onToggleHelp={() => setShowHelp((v) => !v)}
          intervals={intervals}
        />

        <PastePanelRecoveryBar
          otherJob={otherJob}
          resumableJobs={resumableJobs}
          hasJob={job !== null}
          busy={busy}
          groupId={groupId}
          groupName={groupName}
          onCancelOther={onCancel}
          onPick={onPickResumable}
        />

        <PastePanelTargetList
          targets={targets}
          targetsError={targetsError}
          selected={selected}
          jumping={jumping}
          running={running}
          busy={busy}
          truncatedTitles={truncatedTitles}
          listRef={listRef}
          onRadioKeyDown={targetRadio.onKeyDown}
          onRefresh={loadTargets}
          onSelect={(sel) => setSelected(sel)}
          onJump={onJump}
        />

        {job && (
          <PastePanelJobCard
            job={job}
            orderIds={orderIds}
            orderSource={orderSource}
            orderError={orderError}
            running={running}
            busy={busy}
            hasSelected={selected !== null}
            onCancel={onCancel}
            onResume={onResume}
            onResolveUncertain={onResolveUncertain}
          />
        )}

        <div className="clip-paste-actions">
          <button
            className="btn primary"
            onClick={onStart}
            disabled={!selected || running || busy === "start"}
          >
            {busy === "start" ? <Spinner size={12} /> : <Play size={12} />} 开始逐项粘贴
          </button>
          {!selected && <span className="clip-hint">请先选择目标窗口</span>}
        </div>
      </div>
    </div>
  );
}
