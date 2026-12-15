import { useCallback, useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { errorText } from "./shared";
import { useNovelWriteSession } from "./useNovelWriteSession";
import {
  novelWritingActivityClear,
  novelWritingActivityGet,
  novelWritingActivitySettingsSave,
  type WritingActivityDay,
  type WritingActivitySettings,
  type WritingActivitySnapshot,
} from "./writingActivityIpc";

const OPERATION_KINDS = ["novel.writing_activity", "novel.chapter"];
type LoadedActivity = WritingActivitySnapshot & { todayDay?: WritingActivityDay; todayError?: string };

/** 只发布当前月份的最新请求；写入只由明确的用户操作触发，不自动重试。 */
export function useWritingActivity(projectId: string, archived: boolean, blocked: boolean) {
  const [month, setMonth] = useState<string>();
  const [data, setData] = useState<LoadedActivity | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const writeSession = useNovelWriteSession(projectId, archived);

  const reload = useCallback(async () => {
    const token = ++request.current;
    setLoading(true);
    setLoadError(null);
    try {
      const snapshot = await novelWritingActivityGet(projectId, month);
      if (!snapshot || !Array.isArray(snapshot.days)) throw new Error("写作活动返回为空，请重试");
      if (token !== request.current) return;
      const todayMonth = snapshot.today.slice(0, 7);
      let todayDay: WritingActivityDay | undefined;
      let todayError: string | undefined;
      try {
        const today = snapshot.month === todayMonth
          ? snapshot
          : await novelWritingActivityGet(projectId, todayMonth);
        if (!Array.isArray(today?.days) || today.month !== todayMonth || today.today !== snapshot.today) {
          throw new Error("今日写作统计返回不完整，请刷新核对。");
        }
        todayDay = today.days.find((day) => day.date === snapshot.today);
      } catch (error) {
        // 历史月份已成功读取；今日补查失败只影响今日统计。
        todayError = errorText(error);
      }
      if (token === request.current) setData({ ...snapshot, todayDay, todayError });
    } catch (error) {
      if (token === request.current) setLoadError(errorText(error));
    } finally {
      if (token === request.current) setLoading(false);
    }
  }, [projectId, month]);

  useEffect(() => {
    void reload();
    return () => { request.current += 1; };
  }, [reload]);

  useProjectOperationRefresh(projectId, OPERATION_KINDS, () => void reload(), blocked || busy);

  async function write(operation: () => Promise<string>) {
    const session = writeSession.begin();
    if (!session) return false;
    setBusy(true);
    setActionError(null);
    setMessage("");
    try {
      const result = await operation();
      if (!session.current()) return false;
      setMessage(result);
      await reload();
      return true;
    } catch (error) {
      if (session.current()) setActionError(errorText(error));
      return false;
    } finally {
      if (session.finish()) setBusy(false);
    }
  }

  return {
    data: data && (!month || data.month === month) ? data : null,
    month, loading, loadError, actionError, message, busy, reload,
    resetActionError() { setActionError(null); },
    changeMonth(next: string | undefined) {
      request.current += 1;
      setMonth(next);
      setLoadError(null);
      setActionError(null);
      setMessage("");
    },
    saveSettings(settings: WritingActivitySettings) {
      return write(async () => {
        await novelWritingActivitySettingsSave(projectId, settings);
        return "写作活动设置已保存，历史归档日期保持不变。";
      });
    },
    clear(date?: string) {
      return write(async () => {
        const { deleted } = await novelWritingActivityClear(projectId, date);
        return `已删除${date ? ` ${date} 的` : "全书的"}写作活动记录（${deleted} 条），正文保持不变。`;
      });
    },
  };
}
