//! 系统资源面板：真实内存占用与全部固定磁盘容量（每 2 秒刷新）。

import { useEffect, useState } from "react";
import ShellIcon from "../shellIcons";
import { useShellMetrics } from "../useShellMetrics";
import { formatGb, formatTb } from "../shellDataModel";

function diskRole(letter: string, label: string): string {
  if (label) return label;
  return letter.toUpperCase().startsWith("C") ? "系统盘" : "本地磁盘";
}

export default function SysmonPanel() {
  const { metrics, error } = useShellMetrics(2000);
  const [lastUpdated, setLastUpdated] = useState(() => new Date());
  useEffect(() => {
    if (metrics) setLastUpdated(new Date());
  }, [metrics]);

  const memory = metrics?.memory;
  const disks = metrics?.disks ?? [];
  const totalDiskBytes = disks.reduce((sum, disk) => sum + disk.total_bytes, 0);
  const memoryPercent = memory?.percent ?? 0;

  return (
    <section className="ds-panel ds-sysmon-panel" role="dialog" aria-label="磁盘与内存">
      <div className="ds-pop-head">
        <span className="ds-pop-title">系统资源</span>
        <span className="ds-pop-sub">实时刷新 · 更新于 {lastUpdated.toLocaleTimeString("zh-CN", { hour12: false })}</span>
      </div>
      <div className="ds-meter-card">
        <div className="ds-meter-head">
          <b>内存</b>
          <span>{memory ? `${formatGb(memory.used_bytes)} / ${formatGb(memory.total_bytes)}` : "--"}</span>
        </div>
        <div className="ds-meter-big">
          {memory ? `${memoryPercent}%` : "--"}<small>使用中</small>
        </div>
        <div className="ds-meter-track"><i style={{ width: `${memoryPercent}%` }} /></div>
        <div className="ds-meter-legend">
          <span>{memory ? `已用 ${formatGb(memory.used_bytes)}` : "读取中…"}</span>
          <span>{memory ? `可用 ${formatGb(memory.total_bytes - memory.used_bytes)}` : ""}</span>
        </div>
      </div>
      <div className="ds-sysmon-sub">
        <span>磁盘</span>
        <span>{disks.length > 0 ? `${disks.length} 块 · 共 ${formatTb(totalDiskBytes)}` : "读取中…"}</span>
      </div>
      {disks.length === 0 ? (
        <div className="ds-panel-empty">未读取到固定磁盘信息</div>
      ) : (
        <div className="ds-disk-list">
          {disks.map((disk, index) => (
            <div key={disk.letter} className="ds-disk-row">
              <div className="ds-disk-top">
                <span className={`ds-disk-badge${index % 2 === 1 ? " alt" : ""}`}>{disk.letter.replace(":", "")}</span>
                <span className="ds-disk-name">{diskRole(disk.letter, disk.label)}</span>
                <span className="ds-disk-sub">{formatGb(disk.free_bytes)} 可用 · {formatTb(disk.total_bytes)}</span>
              </div>
              <div className="ds-meter-track disk"><i style={{ width: `${disk.percent}%` }} /></div>
              <div className="ds-disk-pct">{disk.percent}% 已用</div>
            </div>
          ))}
        </div>
      )}
      <div className="ds-sysmon-foot">
        <ShellIcon name="memory" size={13} />
        数据来自 GlobalMemoryStatusEx / GetDiskFreeSpaceExW
      </div>
      {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}
    </section>
  );
}