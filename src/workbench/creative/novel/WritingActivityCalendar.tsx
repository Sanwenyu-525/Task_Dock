import { useState } from "react";
import { ConfirmDialog, WorkspacePanel, WorkspaceState } from "../../../components/ui";
import { useWritingActivity } from "./useWritingActivity";
import { WritingActivitySettingsDialog } from "./WritingActivitySettingsDialog";
import type { WritingActivityDay } from "./writingActivityIpc";
import "./writingActivity.css";

export function formatNetWords(value: number) {
  return `${value > 0 ? "+" : ""}${value.toLocaleString("zh-CN")}`;
}

function offsetMonth(month: string, delta: number) {
  const [year, index] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, index - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function ActivityMonth({ month, days, today, selected, onSelect }: {
  month: string; days: WritingActivityDay[]; today: string; selected: string; onSelect: (date: string) => void;
}) {
  const [year, monthNumber] = month.split("-").map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const start = (new Date(`${month}-01T12:00:00Z`).getUTCDay() + 6) % 7;
  const cells = Array.from({ length: Math.ceil((start + count) / 7) * 7 }, (_, index) => {
    const dayNumber = index - start + 1;
    return dayNumber > 0 && dayNumber <= count ? `${month}-${String(dayNumber).padStart(2, "0")}` : null;
  });
  const records = new Map(days.map((day) => [day.date, day]));
  return (
    <table className="novel-writing-month">
      <caption>{month.replace("-", " 年 ")} 月写作记录</caption>
      <thead><tr>{["一", "二", "三", "四", "五", "六", "日"].map((name) => <th key={name} scope="col">周{name}</th>)}</tr></thead>
      <tbody>{Array.from({ length: cells.length / 7 }, (_, row) => <tr key={row}>
        {cells.slice(row * 7, row * 7 + 7).map((date, column) => {
          const record = date ? records.get(date) : undefined;
          return <td key={date ?? `blank-${column}`}>
            {date && <button type="button" className={`novel-writing-day${record ? " has-record" : ""}`}
              aria-pressed={date === selected} aria-current={date === today ? "date" : undefined}
              aria-label={`${date}${date === today ? " 今天" : ""}，${record ? `净增 ${formatNetWords(record.netWords)} 字，保存 ${record.saveCount} 次` : "无保存记录"}`}
              onClick={() => onSelect(date)}>
              <span>{Number(date.slice(-2))}{date === today ? " · 今" : ""}</span>
              <strong>{record ? formatNetWords(record.netWords) : "—"}</strong>
              <small>{record ? `${record.saveCount} 次保存` : "无记录"}</small>
            </button>}
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  );
}

/** key 隔离项目的读取、写入与弹层，切换项目后不保留旧项目选择。 */
export function WritingActivityCalendar(props: { projectId: string; archived: boolean }) {
  return <WritingActivityContent key={props.projectId} {...props} />;
}

function WritingActivityContent({ projectId, archived }: { projectId: string; archived: boolean }) {
  const [selectedDate, setSelectedDate] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [clearTarget, setClearTarget] = useState<string | "all" | null>(null);
  const activity = useWritingActivity(projectId, archived, settingsOpen || clearTarget !== null);
  const { data, loading, loadError, busy } = activity;
  const selected = data && selectedDate.startsWith(data.month) ? selectedDate : data
    ? (data.today.startsWith(data.month) ? data.today : `${data.month}-01`) : "";
  const selectedDay = data?.days.find((day) => day.date === selected);
  const unavailable = !!loadError && /unknown command|command.*not found|unrecognized command|未注册.*命令/i.test(loadError);
  const canWrite = !archived && !busy && !loading && !loadError;
  const retryButton = <button type="button" className="btn" disabled={loading || busy} onClick={() => void activity.reload()}>重试日历</button>;

  return (
    <WorkspacePanel title="写作日历" subtitle="按正文每次保存前后的字数差统计。负数表示删减。"
      testId="writing-activity-calendar" className="novel-writing"
      actions={<>
        <button type="button" className="btn" disabled={loading || busy || settingsOpen || clearTarget !== null} onClick={() => void activity.reload()}>刷新日历</button>
        {!archived && data && <button type="button" className="btn" disabled={!canWrite} onClick={() => { activity.resetActionError(); setSettingsOpen(true); }}>记录设置</button>}
      </>}>
      {loading && <WorkspaceState kind="loading" density="inline" title="正在读取写作活动…" />}
      {loadError && <WorkspaceState kind={unavailable ? "unavailable" : data ? "stale-error" : "error"}
        title={unavailable ? "当前后端尚不支持写作活动" : data ? "日历更新失败，正在显示上次数据" : "写作活动读取失败"}
        hint={unavailable ? "更新到支持写作活动的版本后可重新读取。" : loadError} action={retryButton} />}
      {!data && activity.month && <button type="button" className="btn" disabled={loading || busy} onClick={() => activity.changeMonth(undefined)}>回到本月</button>}
      <p className="novel-writing-receipt" role="status">{activity.message}</p>
      {data && <>
        <p className="novel-writing-note">
          {archived ? "项目已归档，写作活动只读。" : data.settings.enabled ? "正在记录正文保存。" : "记录已关闭，已有记录仍可查看。"}
          {" "}归档时区：{data.settings.timezone === "system" ? "跟随系统时区" : `固定 UTC ${data.settings.timezone}`}。历史日期保持原归档结果。
        </p>
        <dl className="novel-writing-summary">
          <div>
            <dt>今日净增（{data.today}）</dt>
            <dd>{data.todayError ? "—" : `${formatNetWords(data.todayDay?.netWords ?? 0)} 字`}</dd>
            {data.todayError ? <small role="status">今日统计暂无法读取：{data.todayError}</small>
              : <small>{data.todayDay ? `${data.todayDay.saveCount} 次保存` : "今天还没有保存记录"}</small>}
          </div>
          <div><dt>{data.month === data.today.slice(0, 7) ? "本月" : "所选月"}净增</dt><dd>{formatNetWords(data.days.reduce((sum, day) => sum + day.netWords, 0))} 字</dd></div>
          <div><dt>所选月写作天数</dt><dd>{data.days.filter((day) => day.saveCount > 0).length} 天</dd><small>有成功保存即计入，含零增量</small></div>
          <div><dt>当前连续写作</dt><dd>{data.streak} 天</dd><small>今天未保存时从昨天起算</small></div>
        </dl>
        <div className="novel-writing-toolbar" aria-label="月份导航">
          <button type="button" className="btn" disabled={busy || loading} onClick={() => activity.changeMonth(offsetMonth(data.month, -1))}>上个月</button>
          <strong>{data.month}</strong>
          <button type="button" className="btn" disabled={busy || loading} onClick={() => activity.changeMonth(offsetMonth(data.month, 1))}>下个月</button>
          <button type="button" className="btn" disabled={busy || loading || data.month === data.today.slice(0, 7)} onClick={() => activity.changeMonth(data.today.slice(0, 7))}>回到本月</button>
        </div>
        <ActivityMonth month={data.month} days={data.days} today={data.today} selected={selected} onSelect={setSelectedDate} />
        <div className="novel-writing-selected">
          <h4>{selected} 的写作记录</h4>
          <p>{selectedDay ? `净增 ${formatNetWords(selectedDay.netWords)} 字，成功保存 ${selectedDay.saveCount} 次。${selectedDay.netWords === 0 ? "当天有保存，净字数未变化。" : ""}` : "当天没有保存记录。"}</p>
          {!archived && <div className="novel-writing-actions">
            <button type="button" className="btn danger" disabled={!canWrite || !selectedDay} onClick={() => { activity.resetActionError(); setClearTarget(selected); }}>删除所选日期记录</button>
            <button type="button" className="btn danger" disabled={!canWrite} onClick={() => { activity.resetActionError(); setClearTarget("all"); }}>删除全书记录</button>
          </div>}
        </div>
      </>}
      {settingsOpen && data && !archived && <WritingActivitySettingsDialog settings={data.settings} busy={busy} error={activity.actionError}
        onClose={() => setSettingsOpen(false)} onSave={(settings) => { void activity.saveSettings(settings).then((ok) => { if (ok) setSettingsOpen(false); }); }} />}
      <ConfirmDialog open={clearTarget !== null && !archived} danger busy={busy}
        title={clearTarget === "all" ? "删除全书写作活动记录？" : `删除 ${clearTarget ?? ""} 的写作活动记录？`}
        detail={<>{clearTarget === "all" ? "将删除这部作品所有日期的写作活动记录。" : `只删除 ${clearTarget} 归档的写作活动记录。`}此操作不可撤销，正文与章节保持不变。
          {activity.actionError && <><br /><span role="alert">删除失败：{activity.actionError}。可重试，或取消后刷新核对。</span></>}</>}
        confirmLabel="确认删除记录" onCancel={() => { if (!busy) setClearTarget(null); }}
        onConfirm={() => { if (clearTarget !== null) void activity.clear(clearTarget === "all" ? undefined : clearTarget).then((ok) => { if (ok) setClearTarget(null); }); }} />
    </WorkspacePanel>
  );
}
