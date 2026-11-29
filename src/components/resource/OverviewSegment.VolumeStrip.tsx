//! 概览分区 · 多卷紧凑卷条（并列展示各卷只读使用率）。
//!
//! 从 `OverviewSegment.tsx` 拆出；每个卷的状态文案、迷你条参数与 aria
//! 由父级装配，本组件只渲染卷条与卷 chip，不发起 IPC。

import { useLocale } from "../../hooks/useLocale";
import { MiniMeter } from "./charts";
import type { VolumeChip } from "./OverviewSegment.useOverviewModel";

interface VolumeStripProps {
  chips: VolumeChip[];
}

export default function VolumeStrip({ chips }: VolumeStripProps) {
  const { t } = useLocale();

  return (
    <div className="resource-volume-strip" role="list" aria-label={t("resource.volumes.title")}>
      {chips.map((chip) => (
        <div
          className="resource-volume-chip"
          role="listitem"
          key={chip.volume}
          data-tip={chip.tip}
        >
          <span className="resource-volume-name">{chip.volume}</span>
          <span className="resource-volume-value">{chip.valueText}</span>
          <MiniMeter
            percent={chip.meterPercent}
            tone={chip.meterTone}
            ariaLabel={chip.ariaLabel}
          />
        </div>
      ))}
    </div>
  );
}
