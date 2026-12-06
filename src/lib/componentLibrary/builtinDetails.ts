//! 稳定详情分片按选择加载；同一分片共用在途请求，失败后允许重试。
import { BUILTIN_DETAIL_LOADERS } from "./builtinDetailLoaders.generated";
import type { BuiltinDetailCollections } from "./manifestCodec";
import type { ComponentAssetMeta, DesignTokenMeta, StyleAssetMeta } from "./manifestTypes";

export type BuiltinDetailKind = "react-component" | "style" | "hook" | "design-token";
export type BuiltinDetail = ComponentAssetMeta | StyleAssetMeta | DesignTokenMeta | Record<string, unknown>;
const fields = { "react-component": "assets", style: "styleAssets", hook: "hooks", "design-token": "tokens" } as const;
const requests = new Map<string, Promise<BuiltinDetailCollections>>();

function shardOf(kind: BuiltinDetailKind, id: string): string {
  let hash = 2166136261;
  for (const character of `${kind}:${id}`) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 64).toString(16).padStart(2, "0");
}

export function loadBuiltinDetail(kind: "react-component", id: string): Promise<ComponentAssetMeta | null>;
export function loadBuiltinDetail(kind: "style", id: string): Promise<StyleAssetMeta | null>;
export function loadBuiltinDetail(kind: "design-token", id: string): Promise<DesignTokenMeta | null>;
export function loadBuiltinDetail(kind: "hook", id: string): Promise<Record<string, unknown> | null>;
export function loadBuiltinDetail(kind: BuiltinDetailKind, id: string): Promise<BuiltinDetail | null>;
export async function loadBuiltinDetail(kind: BuiltinDetailKind, id: string): Promise<BuiltinDetail | null> {
  const shard = shardOf(kind, id);
  let request = requests.get(shard);
  if (!request) {
    request = BUILTIN_DETAIL_LOADERS[shard]().then((module) => module.BUILTIN_DETAILS);
    requests.set(shard, request);
    request.catch(() => { if (requests.get(shard) === request) requests.delete(shard); });
  }
  const details = await request;
  return details[fields[kind]].find((asset) => (asset.id ?? `token:${asset.name}`) === id) ?? null;
}
