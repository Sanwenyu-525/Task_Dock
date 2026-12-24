//! 手机互传面板（胶囊内）。
//!
//! 定位：**面板虽小，能力不打折**——完整页「文件互传 + 配对 + 投屏」的能力都在这里
//! 就地可用，且全部消费同一份共享内核（`mobile/useMobileSyncCore`、
//! `mobile/useMobilePairingCore`、`mobile/useMobileCastCore`），本文件只做排版：
//! - 服务卡：状态 + 开关 + 可复制地址 + 监听端口 + TLS 指纹；
//! - 配对：面板内二级视图（二维码 / 6 位配对码 / 倒计时 / 重新生成 / 开启并生成）；
//! - 发送文件、打开接收文件夹、虚拟屏深链；
//! - 已配对设备（在线/最近连接 + 撤销确认）；
//! - 传输记录（缩略图 / 接收进度 / 定位 / 选分组加入暂存架 / 查看暂存项 / 删除确认）；
//! - 投屏会话（会话行实时缩略图 + 实时/冻结状态；点缩略图进面板内沉浸预览，
//!   沉浸预览给「打开完整画面」深链与「停止」）。
//!
//! 真实性约束：
//! - 服务未监听就显示「已停止 / 启动失败」，不把 `running=false` 说成「等待连接」；
//! - 读取失败显示错误态 + 重试 + 完整页出口，绝不伪装成「还没有配对的手机」；
//! - 传输记录按后端真实状态展示（接收中给出分片进度），失败不显示「已接收」；
//! - 撤销设备 / 删除记录必须先经面板内确认条，确认后才调后端。

import { ArrowDownLeft, ArrowUpRight, MonitorSmartphone, RefreshCw, Smartphone } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import { EmptyState, PanelHead } from "./PanelKit";
import { useMobilePanel } from "./MobileLite.useMobilePanel";
import MobileLitePairing from "./MobileLite.pairing";
import MobileLiteCast from "./MobileLite.cast";
import {
  ActionBar,
  CastRow,
  ConfirmBar,
  DeviceRow,
  GroupPickBar,
  ServiceCard,
  TransferRow,
} from "./MobileLite.rows";

export default function MobileLite() {
  const { t } = useLocale();
  const panel = useMobilePanel();
  const deviceTotal = panel.status?.devices.length ?? 0;
  const castSession = panel.cast.status?.session ?? null;

  // 配对：面板内二级视图（不弹 Dialog——340×440 窗口被 Win32 区域裁切）。
  if (panel.pairingOpen) {
    return (
      <MobileLitePairing
        onClose={panel.closePairing}
        onOpenFull={() => {
          panel.closePairing();
          panel.openFull();
        }}
      />
    );
  }

  // 投屏沉浸预览：整面板显示最新一帧 + 打开完整画面 + 停止（与配对同为面板内二级视图）。
  if (panel.castExpanded) {
    return (
      <MobileLiteCast
        cast={panel.cast}
        busy={panel.castBusy}
        onClose={panel.collapseCast}
        onOpenFull={() => {
          panel.collapseCast();
          panel.openPane("cast");
        }}
        onStop={() => void panel.stopCast()}
      />
    );
  }

  // 确认条 / 分组选择条放在滚动区外（标题与列表之间）：列表滚在底部时点删除或
  // 加入暂存架，条带也必须立刻出现在视野里；若留在 .cap-list 顶部会被滚出可视区。
  const bar = panel.confirm ? (
    <ConfirmBar
      confirm={panel.confirm}
      busy={panel.confirmBusy}
      onConfirm={() => void panel.runConfirm()}
      onCancel={panel.cancelConfirm}
    />
  ) : panel.groupPick ? (
    <GroupPickBar
      fileName={panel.groupPick.file.name}
      groups={panel.groupPick.groups}
      busy={panel.shelfBusyId !== null}
      onPick={(groupId) => void panel.pickGroup(groupId)}
      onCancel={panel.cancelGroupPick}
    />
  ) : null;

  return (
    <>
      <PanelHead
        title={t("capsule.mobile.title")}
        sub={panel.sub}
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.mobile.refresh")}
            data-tip={t("capsule.mobile.refresh")}
            data-tip-placement="left"
            onClick={panel.reload}
          >
            <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />

      {bar ? (
        <div className="cap-mobile-bar" role="region" aria-live="polite">
          {bar}
        </div>
      ) : null}

      <div className="cap-list cap-mobile-list">
        <ServiceCard
          service={panel.service}
          enabled={panel.enabled}
          port={panel.port}
          fingerprint={panel.fingerprint}
          onToggle={(next) => void panel.toggleService(next)}
          onChangePort={(value) => void panel.changePort(value)}
          onCopy={() => void panel.copyAddress()}
        />

        <ActionBar
          sendBusy={panel.sendBusy}
          onPair={panel.openPairing}
          onSend={() => void panel.pickFiles()}
          onInbox={panel.openInbox}
          onScreen={() => panel.openPane("screen")}
        />

        {panel.readError ? (
          <EmptyState
            icon={<Smartphone size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.mobile.loadFailed")}
            tone="error"
            actionLabel={t("capsule.mobile.retry")}
            onAction={panel.reload}
          />
        ) : null}

        {panel.empty ? (
          <EmptyState
            icon={<Smartphone size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.mobile.empty")}
            actionLabel={t("capsule.mobile.pair")}
            onAction={panel.openPairing}
          />
        ) : null}

        {!panel.readError && panel.devices.length > 0 ? (
          <>
            <p className="cap-file-section">
              {t("capsule.mobile.devices")} · {deviceTotal}
            </p>
            {panel.devices.map((device) => (
              <DeviceRow
                key={device.id}
                device={device}
                now={panel.now}
                onRevoke={panel.askRevoke}
              />
            ))}
            {panel.hiddenDevices > 0 ? (
              <p className="cap-mobile-more">
                {t("capsule.mobile.moreDevices", { count: panel.hiddenDevices })}
              </p>
            ) : null}
          </>
        ) : null}

        {!panel.readError && castSession ? (
          <CastRow
            deviceName={castSession.device_name}
            width={castSession.width}
            height={castSession.height}
            fps={castSession.fps}
            tone={panel.castTone}
            frameUrl={panel.cast.frame?.data ?? null}
            busy={panel.castBusy}
            onExpand={panel.expandCast}
            onOpenFull={() => panel.openPane("cast")}
            onStop={() => void panel.stopCast()}
          />
        ) : null}

        {!panel.readError && !panel.empty && panel.transferTotal === 0 ? (
          <>
            <p className="cap-file-section">{t("capsule.mobile.transfers")} · 0</p>
            <div className="cap-mobile-hint">
              <p>
                <ArrowDownLeft size={13} strokeWidth={1.9} aria-hidden="true" />
                {t("capsule.mobile.transfersEmpty")}
              </p>
              <span>{t("capsule.mobile.transfersEmptyHint")}</span>
            </div>
          </>
        ) : null}

        {!panel.readError && panel.transfers.length > 0 ? (
          <>
            <p className="cap-file-section">
              {t("capsule.mobile.transfers")} · {panel.transferTotal}
            </p>
            {panel.transfers.map((file) => (
              <TransferRow
                key={file.id}
                file={file}
                thumb={panel.thumbs[file.id]}
                failed={panel.shelfFailures[file.id]}
                shelfBusy={panel.shelfBusyId === file.id}
                onReveal={(target) => void panel.revealFile(target)}
                onImport={panel.askImport}
                onRetry={(target) => void panel.retryImport(target)}
                onShelf={panel.openShelf}
                onDelete={panel.askDelete}
              />
            ))}
            {panel.hiddenTransfers > 0 ? (
              <p className="cap-mobile-more">
                {t("capsule.mobile.moreTransfers", { count: panel.hiddenTransfers })}
                <button type="button" className="cap-link" onClick={panel.openFull}>
                  {t("capsule.mobile.openFull")}
                </button>
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="cap-foot">
        <span className="cap-foot-note">
          <MonitorSmartphone size={12} strokeWidth={1.8} aria-hidden="true" />
          {t("capsule.mobile.footNote")}
        </span>
        <button type="button" className="cap-link" onClick={panel.openFull}>
          {t("capsule.mobile.openFull")}
          <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}