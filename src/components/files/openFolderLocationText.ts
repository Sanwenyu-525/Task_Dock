//! 打开文件夹对话框的文案表：已知文件夹、卷类型/状态、网络盘错误码与查询状态。

import type { MessageKey } from "../../i18n";
import type { FsKnownFolderKind } from "../../lib/contracts/models/file-workspace";
import type { FsVolumeSnapshot } from "../../lib/bridge";

export const KNOWN_FOLDER_NAMES: Record<FsKnownFolderKind, MessageKey> = {
  desktop: "fw.dialog.knownFolderDesktop",
  documents: "fw.dialog.knownFolderDocuments",
  downloads: "fw.dialog.knownFolderDownloads",
  pictures: "fw.dialog.knownFolderPictures",
  music: "fw.dialog.knownFolderMusic",
  videos: "fw.dialog.knownFolderVideos",
  links: "fw.dialog.knownFolderLinks",
  saved_games: "fw.dialog.knownFolderSavedGames",
};

export const KNOWN_FOLDER_ISSUES: Record<string, MessageKey> = {
  FS_KNOWN_FOLDER_NOT_FOUND: "fw.dialog.knownFolderNotFound",
  FS_KNOWN_FOLDER_ACCESS_DENIED: "fw.dialog.knownFolderAccessDenied",
  FS_KNOWN_FOLDER_NOT_DIRECTORY: "fw.dialog.knownFolderNotDirectory",
  FS_KNOWN_FOLDER_API_FAILED: "fw.dialog.knownFolderApiFailed",
  FS_KNOWN_FOLDER_IO_ERROR: "fw.dialog.knownFolderIoError",
  FS_KNOWN_FOLDER_TIMEOUT: "fw.dialog.knownFolderTimedOut",
  FS_KNOWN_FOLDER_IN_FLIGHT: "fw.dialog.knownFolderTimedOut",
};

export const VOLUME_TYPES: Record<FsVolumeSnapshot["driveType"], MessageKey> = {
  fixed: "fw.dialog.volumeTypeFixed",
  removable: "fw.dialog.volumeTypeRemovable",
  remote: "fw.dialog.volumeTypeNetwork",
  optical: "fw.dialog.volumeTypeOptical",
  ramdisk: "fw.dialog.volumeTypeRam",
  unknown: "fw.dialog.volumeTypeUnknown",
};

export const VOLUME_STATUSES: Record<FsVolumeSnapshot["status"], MessageKey> = {
  ready: "fw.dialog.volumeReady",
  not_ready: "fw.dialog.volumeNotReady",
  offline: "fw.dialog.volumeOffline",
  access_denied: "fw.dialog.volumeAccessDenied",
  unknown: "fw.dialog.volumeUnknown",
};

export const NETWORK_ERRORS: Record<string, MessageKey> = {
  FS_NETWORK_DRIVE_BUSY: "fw.drive.networkDriveBusy",
  FS_NETWORK_PROVIDER_BUSY: "fw.drive.networkProviderBusy",
  FS_NETWORK_DRIVE_IN_USE: "fw.drive.networkLetterInUse",
  FS_NETWORK_ACCESS_DENIED: "fw.drive.networkAccessDenied",
  FS_NETWORK_AUTHENTICATION_FAILED: "fw.drive.networkAuthenticationFailed",
  FS_NETWORK_CREDENTIAL_CONFLICT: "fw.drive.networkCredentialConflict",
  FS_NETWORK_UNAVAILABLE: "fw.drive.networkUnavailable",
  FS_NETWORK_INVALID_DRIVE_ROOT: "fw.drive.networkIdentityChanged",
  FS_NETWORK_NOT_MAPPED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_IDENTITY_CHANGED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_IDENTITY_REQUIRED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_OPERATION_BUSY: "fw.drive.networkOperationBusy",
  FS_NETWORK_OPERATION_PENDING: "fw.drive.networkOperationPending",
  FS_NETWORK_OWNER_UNAVAILABLE: "fw.drive.networkDialogUnavailable",
  FS_NETWORK_DIALOG_UNAVAILABLE: "fw.drive.networkDialogUnavailable",
  FS_NETWORK_UNSUPPORTED: "fw.drive.networkUnsupported",
  FS_NETWORK_MAP_FAILED: "fw.drive.networkUnknownError",
  FS_NETWORK_UNMAP_FAILED: "fw.drive.networkUnknownError",
};

export type QueryState<T> =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: T };
