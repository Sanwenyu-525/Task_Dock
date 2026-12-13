import { useCallback, useEffect, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { errorMessage, normalizeError } from "../../../lib/errors";
import type { CreativeModuleProps } from "../types";
import * as api from "./ipc";
import type { GameAsset } from "./types";
import { assetEditorDraft, type AssetEditorDraft } from "./assetRegistryModel";

/** 登记批次与在途动作归属当前挂载的项目实例；调用方按 projectId 设置 key。 */
export function useGameAssetRegistry({ projectId, readonly, onNotice }: {
  projectId: string;
  readonly: boolean;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [diagnosedAt, setDiagnosedAt] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<AssetEditorDraft | null>(null);
  const live = useRef(true);
  const locked = useRef(false);
  const readId = useRef(0);
  const readonlyRef = useRef(readonly);
  readonlyRef.current = readonly;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; readId.current += 1; };
  }, []);

  useEffect(() => { if (readonly) setDraft(null); }, [readonly]);

  const reload = useCallback(async () => {
    const request = ++readId.current;
    setLoading(true);
    setReadError(null);
    try {
      const result = await api.gameAssetList(projectId);
      if (!live.current || request !== readId.current) return null;
      setAssets(result.assets);
      setDiagnosedAt(new Date().toISOString());
      return result.assets;
    } catch (e) {
      if (live.current && request === readId.current) setReadError(errorMessage(e));
      return null;
    } finally {
      if (live.current && request === readId.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void reload(); }, [reload]);

  async function run(action: () => Promise<void>, write = true) {
    if (locked.current || (write && readonlyRef.current)) return false;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return live.current;
    } catch (e) {
      if (!live.current) return false;
      const message = errorMessage(e);
      setError(message);
      onNotice("error", message);
      return false;
    } finally {
      locked.current = false;
      if (live.current) setBusy(false);
    }
  }

  function edit(asset?: GameAsset, relocate = false) {
    if (locked.current || readonlyRef.current) return;
    setDraft(assetEditorDraft(asset, relocate));
    setError(null);
  }

  async function pickFile() {
    if (!draft) return;
    const current = draft;
    await run(async () => {
      const selected = await openFileDialog({
        multiple: false, directory: false,
        title: current.mode === "relocate" ? "重新定位游戏资源文件" : "选择游戏资源文件",
      });
      if (!live.current || readonlyRef.current || typeof selected !== "string" || !selected) return;
      setDraft((value) => value === current ? {
        ...value, path: selected,
        name: value.name.trim() ? value.name : selected.split(/[\\/]/).pop() ?? "",
      } : value);
    });
  }

  async function save() {
    if (!draft || draft.conflict) return;
    const current = draft;
    if (!current.path.trim() || (current.mode !== "relocate" && !current.name.trim())) {
      setError("资源名称与路径不能为空");
      return;
    }
    if (current.mode === "relocate" && !/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/i.test(current.path.trim())) {
      setError("请输入新文件的绝对路径");
      return;
    }
    await run(async () => {
      try {
        if (current.mode === "relocate" && current.asset) {
          const result = await api.gameAssetRelocate({
            projectId, assetId: current.asset.id, path: current.path.trim(),
            expectedUpdatedAt: current.asset.updatedAt,
          });
          if (!live.current) return;
          setAssets((rows) => rows.map((asset) => asset.id === result.asset.id ? result.asset : asset));
        } else {
          const pathChanged = !current.asset || current.path.trim() !== current.asset.path.trim();
          const result = await api.gameAssetSave({
            id: current.asset?.id ?? null, projectId,
            kind: current.kind, name: current.name.trim(), path: pathChanged ? current.path.trim() : null,
            itemId: current.itemId || null, note: current.note || null,
            ...(current.asset ? { expectedUpdatedAt: current.asset.updatedAt } : {}),
          });
          if (!live.current) return;
          if (current.asset && result.asset.projectId === projectId && result.asset.id === current.asset.id) {
            // Update only the saved row; reloading remains authoritative for the bounded batch.
            setAssets((rows) => rows.map((asset) =>
              asset.projectId === projectId && asset.id === result.asset.id ? result.asset : asset));
          }
        }
      } catch (e) {
        if (live.current && normalizeError(e).code === "CONFLICT") {
          setDraft((value) => value ? { ...value, conflict: true } : value);
        }
        throw e;
      }
      if (!live.current) return;
      setDraft(null);
      onNotice("ok", current.mode === "relocate" ? "已重新定位，原登记信息与关联已保留" : "资源已登记");
      await reload();
    });
  }

  async function refreshConflict() {
    if (!draft?.asset) return;
    const current = draft;
    await run(async () => {
      const rows = await reload();
      if (!live.current || !rows || readonlyRef.current) return;
      const latest = rows.find((asset) => asset.id === current.asset?.id);
      if (!latest) {
        // 批次有上限，未返回不能证明已删除。保留冲突草稿并禁止旧版本提交。
        setError("当前批次未找到该资源。未保存的改动已保留，可刷新重试或取消");
        return;
      }
      if (current.mode !== "relocate") {
        // Fresh list metadata must not re-authorize a stale full-record edit.
        setError("已刷新当前登记。请先核对保留的草稿，再取消并从列表重新编辑，避免覆盖其他改动。");
        return;
      }
      setDraft({ ...current, asset: latest, conflict: false });
    });
  }

  async function remove(asset: GameAsset) {
    return run(async () => {
      await api.gameAssetDelete(asset.id);
      if (!live.current) return;
      if (draft?.asset?.id === asset.id) setDraft(null);
      onNotice("ok", "资源登记已删除（原文件未改动）");
      await reload();
    });
  }

  async function openFile(asset: GameAsset) {
    await run(() => api.fsOpen(asset.path).then(() => undefined), false);
  }

  return {
    assets, loading, diagnosedAt, readError, error, busy, draft, setDraft, edit, save, pickFile,
    refreshConflict, remove, openFile,
    refresh: () => run(async () => { await reload(); }, false),
    cancel: () => { if (!locked.current) { setDraft(null); setError(null); } },
  };
}
