import type { LifeDocumentLink } from "../../lib/lifeBridge";

/** 票据在桌面端可执行的动作。`pending` = 原图还不在本机，任何“打开”都会说谎。 */
export type ReceiptAction = "shelf" | "mobile_file" | "pending" | "missing" | "unsupported";

export interface ReceiptState {
  /** 徽标文案：描述文件现在真实在哪，不只看 transfer_state。 */
  label: string;
  /** 复用既有 life-chip 色调类，不新增平行视觉机制。 */
  tone: "local" | "transferred" | "metadata_only" | "missing";
  action: ReceiptAction;
  /** 桌面端可直接打开的暂存架条目 id。 */
  shelfRef: string | null;
  /** 文件互传记录 id（文件已到电脑，但尚未导入暂存架）。 */
  mobileFileId: string | null;
}

/**
 * 票据状态判定。
 *
 * `transfer_state` 只说明“同步到哪一步”，不能单独决定展示：
 * - `remote_source=shelf_item`：原图已导入桌面暂存架，可直接预览；
 * - `remote_source=file`：文件已到电脑（文件互传接收目录），但**尚未导入暂存架**，
 *   不能再显示“原图尚未传输”，只能定位文件并提示导入；
 * - `document_source=shelf_item` 且无远端引用：桌面自己选的暂存架文件；
 * - `document_source=capture_asset` 且无远端引用：只有元数据同步，原图仍在手机。
 */
export function receiptStateInfo(link: LifeDocumentLink): ReceiptState {
  const remoteRef = (link.remote_ref ?? "").trim();
  const docRef = (link.document_ref ?? "").trim();
  if (link.transfer_state === "missing") {
    return {
      label: "原始文件缺失",
      tone: "missing",
      action: "missing",
      shelfRef: null,
      mobileFileId: null,
    };
  }
  if (remoteRef && link.remote_source === "shelf_item") {
    return {
      label: "已导入暂存架",
      tone: "transferred",
      action: "shelf",
      shelfRef: remoteRef,
      mobileFileId: null,
    };
  }
  if (remoteRef && link.remote_source === "file") {
    if (link.local_file_available === false) {
      return { label: "本机无互传记录", tone: "missing", action: "missing", shelfRef: null, mobileFileId: null };
    }
    return {
      label: "已到电脑 · 待导入",
      tone: "metadata_only",
      action: "mobile_file",
      shelfRef: null,
      mobileFileId: remoteRef,
    };
  }
  if (link.transfer_state === "transferred") {
    // 数据库里不该出现：transferred 必须带 remote_ref（B2 已禁止裸创建）。
    // 展示成异常而不是“待传输”，避免把损坏状态伪装成正常流程。
    return {
      label: "状态异常 · 缺少远端引用",
      tone: "missing",
      action: "pending",
      shelfRef: null,
      mobileFileId: null,
    };
  }
  if (link.document_source === "shelf_item") {
    return {
      label: "本机文件",
      tone: "local",
      action: "shelf",
      shelfRef: docRef,
      mobileFileId: null,
    };
  }
  if (link.document_source === "capture_asset") {
    return {
      label: "仅元数据同步",
      tone: "metadata_only",
      action: "pending",
      shelfRef: null,
      mobileFileId: null,
    };
  }
  if (link.document_source === "file") {
    return {
      label: "本机文件引用",
      tone: "local",
      action: "unsupported",
      shelfRef: null,
      mobileFileId: null,
    };
  }
  return {
    label: "任务附件",
    tone: "local",
    action: "unsupported",
    shelfRef: null,
    mobileFileId: null,
  };
}
