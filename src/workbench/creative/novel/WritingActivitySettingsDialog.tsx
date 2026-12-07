import { useId, useState } from "react";
import { Dialog, Select, Switch } from "../../../components/ui";
import type { WritingActivitySettings } from "./writingActivityIpc";

const ZONES = [
  { value: "system", label: "跟随系统时区" },
  { value: "+00:00", label: "UTC +00:00" },
  { value: "+08:00", label: "固定 UTC +08:00" },
  { value: "-05:00", label: "固定 UTC -05:00" },
  { value: "custom", label: "自定义 UTC 偏移" },
];

export function WritingActivitySettingsDialog({ settings, busy, error, onSave, onClose }: {
  settings: WritingActivitySettings;
  busy: boolean;
  error: string | null;
  onSave: (settings: WritingActivitySettings) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [zone, setZone] = useState(ZONES.some((item) => item.value === settings.timezone) ? settings.timezone : "custom");
  const [offset, setOffset] = useState(settings.timezone === "system" ? "+08:00" : settings.timezone);
  const validOffset = /^[+-](?:0\d|1\d|2[0-3]):[0-5]\d$/.test(offset);
  const invalid = zone === "custom" && !validOffset;

  return (
    <Dialog open title="写作活动记录设置" onClose={() => { if (!busy) onClose(); }} size="sm"
      footer={<>
        <button type="button" className="btn primary" disabled={busy || invalid}
          onClick={() => onSave({ enabled, timezone: zone === "custom" ? offset : zone })}>
          {busy ? "正在保存…" : "保存设置"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
      </>}>
      <div className="novel-writing-settings">
        <Switch checked={enabled} onChange={setEnabled} disabled={busy} label="记录写作活动" />
        <p>仅记录正文保存的字数变化与次数，不记录正文。关闭后保留已有记录，重新开启不补记停用期间的变化。</p>
        <label htmlFor={`${id}-zone`}>归档时区</label>
        <Select id={`${id}-zone`} ariaLabel="归档时区" value={zone} options={ZONES} disabled={busy} onChange={setZone} block />
        {zone === "custom" && <>
          <label htmlFor={`${id}-offset`}>固定 UTC 偏移</label>
          <input id={`${id}-offset`} className="novel-input" value={offset} disabled={busy}
            aria-invalid={invalid} aria-describedby={`${id}-hint`} onChange={(event) => setOffset(event.target.value)} />
          <span id={`${id}-hint`}>输入 +05:30、+09:30 等 ±HH:MM 格式，小时 00–23，分钟 00–59。</span>
        </>}
        <p>以后保存的正文按新时区归档。固定偏移全年使用相同的 UTC 差值。</p>
        {error && <p role="alert">保存失败：{error}。可保留当前设置重试。</p>}
      </div>
    </Dialog>
  );
}
