// 已配对 Hub 的本机持久化（P3）：存 kv 表（非敏感元数据），供后续设备页/发现/会话使用。
// 不存私钥、令牌或 invitation secret；读取遇到坏数据按空列表处理，不阻塞应用启动。
import { getSetting, setSetting } from "./kv";
import {
  PAIRED_HUB_CAPABILITIES,
  isValidPairedHubRecord,
  type PairedHubCapability,
  type PairedHubRecord,
} from "../lib/hub/pairedHub";

export const PAIRED_HUBS_SETTING_KEY = "hub.paired.v1";
const MAX_PAIRED_HUBS = 8;

function normalizeCapabilities(): PairedHubCapability[] {
  return [...PAIRED_HUB_CAPABILITIES];
}

function parseStored(raw: string | null): PairedHubRecord[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isValidPairedHubRecord).map((record) => ({
    ...record,
    identityFingerprint: record.identityFingerprint.toLowerCase(),
    capabilities: normalizeCapabilities(),
  }));
}

export async function listPairedHubs(): Promise<PairedHubRecord[]> {
  let raw: string | null = null;
  try {
    raw = await getSetting(PAIRED_HUBS_SETTING_KEY);
  } catch {
    return [];
  }
  return parseStored(raw).sort((a, b) => Date.parse(b.pairedAt) - Date.parse(a.pairedAt));
}

export async function getPairedHub(hubDeviceId: string): Promise<PairedHubRecord | null> {
  const hubs = await listPairedHubs();
  return hubs.find((hub) => hub.hubDeviceId === hubDeviceId) ?? null;
}

export async function savePairedHub(record: PairedHubRecord): Promise<void> {
  if (!isValidPairedHubRecord(record)) {
    throw new Error("已配对 Hub 记录不合法");
  }
  const sanitized: PairedHubRecord = {
    ...record,
    displayName: record.displayName.trim().slice(0, 64) || "电脑 Hub",
    identityFingerprint: record.identityFingerprint.toLowerCase(),
    capabilities: normalizeCapabilities(),
  };
  const existing = await listPairedHubs();
  const merged = [sanitized, ...existing.filter((item) => item.hubDeviceId !== sanitized.hubDeviceId)];
  await setSetting(PAIRED_HUBS_SETTING_KEY, JSON.stringify(merged.slice(0, MAX_PAIRED_HUBS)));
}

export async function removePairedHub(hubDeviceId: string): Promise<void> {
  const existing = await listPairedHubs();
  const remaining = existing.filter((item) => item.hubDeviceId !== hubDeviceId);
  if (remaining.length === existing.length) return;
  await setSetting(PAIRED_HUBS_SETTING_KEY, JSON.stringify(remaining));
}