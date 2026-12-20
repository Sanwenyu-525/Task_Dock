//! 保险箱面板共享常量与纯工具（自 VaultPanel.tsx 原样拆出）。

import type { VaultRecordType, VaultSecretField } from "../../../lib/vault";

export const TYPE_OPTIONS: Array<{ value: VaultRecordType; label: string }> = [
  { value: "password", label: "账号密码" },
  { value: "api_key", label: "API 密钥" },
  { value: "license", label: "软件许可证" },
  { value: "recovery", label: "账户恢复资料" },
  { value: "memo", label: "私密备忘" },
  { value: "device", label: "设备凭据" },
  { value: "ssh", label: "SSH 私钥" },
];

export const TYPE_LABEL = Object.fromEntries(TYPE_OPTIONS.map((t) => [t.value, t.label])) as Record<
  VaultRecordType,
  string
>;

export const DEFAULT_FIELDS: Record<VaultRecordType, VaultSecretField[]> = {
  password: [
    { id: "password", label: "密码", kind: "password", encoding: "utf8", value: "" },
  ],
  api_key: [
    { id: "api_key", label: "API Key", kind: "password", encoding: "utf8", value: "" },
    { id: "secret_key", label: "Secret Key", kind: "password", encoding: "utf8", value: "" },
    { id: "access_token", label: "Access Token", kind: "password", encoding: "utf8", value: "" },
    { id: "refresh_token", label: "Refresh Token", kind: "password", encoding: "utf8", value: "" },
  ],
  license: [
    { id: "license_key", label: "许可证密钥", kind: "password", encoding: "utf8", value: "" },
    { id: "activation_code", label: "激活码", kind: "password", encoding: "utf8", value: "" },
    { id: "expires_on", label: "到期日期", kind: "date", encoding: "utf8", value: "" },
  ],
  recovery: [
    {
      id: "recovery_codes",
      label: "双重验证恢复码",
      kind: "multiline",
      encoding: "utf8",
      value: "",
    },
    { id: "backup_email", label: "备用邮箱", kind: "text", encoding: "utf8", value: "" },
    { id: "recovery_phone", label: "恢复电话", kind: "text", encoding: "utf8", value: "" },
    {
      id: "instructions",
      label: "恢复说明",
      kind: "multiline",
      encoding: "utf8",
      value: "",
    },
  ],
  memo: [
    { id: "memo", label: "私密内容", kind: "multiline", encoding: "utf8", value: "" },
  ],
  device: [
    { id: "host", label: "管理地址", kind: "text", encoding: "utf8", value: "" },
    { id: "username", label: "用户名", kind: "text", encoding: "utf8", value: "" },
    { id: "password", label: "密码", kind: "password", encoding: "utf8", value: "" },
  ],
  ssh: [
    {
      id: "private_key",
      label: "私钥（PEM/OpenSSH 原文）",
      kind: "multiline",
      encoding: "utf8",
      value: "",
    },
    { id: "passphrase", label: "口令", kind: "password", encoding: "utf8", value: "" },
    {
      id: "public_key",
      label: "公钥",
      kind: "multiline",
      encoding: "utf8",
      value: "",
    },
  ],
};

export function formatDate(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function mask(value: string): string {
  const len = Math.min(Math.max(value.length, 8), 48);
  return "•".repeat(len);
}

export function newId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}
