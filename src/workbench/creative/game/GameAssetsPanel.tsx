//! 游戏资源：引擎事实、资源登记及制作事项关联；事项管理统一从制作事项模块进入。
//!
//! 边界：
//! - 只读制作事项供资源关联，不在资源页重复增删改；
//! - 资源只存路径与元数据，不复制原文件；删除登记不删除外部文件；
//! - 归档项目只读；非 game 类型防御性降级；失败可见 + 可重试。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  RefreshCw,
} from "lucide-react";

import Select from "../../../components/ui/Select";
import { errorMessage } from "../../../lib/errors";
import type { WorkspaceItem } from "../../../lib/bridge";
import type { CreativeModuleProps } from "../types";
import * as api from "./ipc";
import {
  engineLabel,
  type GameDetectionReport,
  type GameEngine,
  type GameProjectFact,
} from "./types";
import { GameAssetRegistry } from "./GameAssetRegistry";

export default function GameAssetsPanel(props: CreativeModuleProps) {
  return <GameAssetsPanelContent key={props.projectId} {...props} />;
}

function GameAssetsPanelContent({
  projectId,
  kind,
  archived,
  onNotice,
  switchModule,
}: CreativeModuleProps) {
  const readonly = archived || kind !== "game";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detection, setDetection] = useState<GameDetectionReport | null>(null);
  const [facts, setFacts] = useState<GameProjectFact | null>(null);
  const [items, setItems] = useState<WorkspaceItem[]>([]);

  const [itemsLoaded, setItemsLoaded] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [manualEngine, setManualEngine] = useState<GameEngine>("unknown");
  const [manualVersion, setManualVersion] = useState("");
  const [saving, setSaving] = useState(false);

  const live = useRef(true);
  const locked = useRef(false);
  const readonlyRef = useRef(readonly);
  readonlyRef.current = readonly;
  const readId = useRef(0);
  const notice: CreativeModuleProps["onNotice"] = (...args) => { if (live.current) onNotice(...args); };
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; readId.current += 1; };
  }, []);

  const reload = useCallback(async () => {
    const request = ++readId.current;
    setLoading(true);
    setError(null);
    setItemsError(null);
    const [det, itemRes] = await Promise.allSettled([
      api.gameProjectDetect(projectId), api.workspaceItemList(projectId),
    ]);
    if (!live.current || request !== readId.current) return;
    if (det.status === "fulfilled") {
      setDetection(det.value.detection);
      setFacts(det.value.facts);
    } else setError(errorMessage(det.reason));
    if (itemRes.status === "fulfilled") {
      setItems(itemRes.value.items);
      setItemsLoaded(true);
    } else setItemsError(errorMessage(itemRes.reason));
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    if (kind === "game") void reload();
  }, [reload, kind]);

  async function runDetectAndPersist() {
    if (locked.current || readonlyRef.current) return;
    locked.current = true;
    setSaving(true);
    try {
      const det = await api.gameProjectDetect(projectId);
      if (!live.current) return;
      setDetection(det.detection);
      setFacts(det.facts);
      if (det.detection.engine === "unknown") {
        notice("info", "未识别到已知引擎特征，可手动指定");
      } else {
        let persisted = det.facts;
        if (persisted?.detectionMethod !== "manual") {
          const saved = await api.gameProjectFactsSave({
            projectId,
            engine: det.detection.engine,
            detectionMethod: "auto",
            evidence: det.detection.evidence.join("; "),
            engineVersion: det.detection.engineVersion || null,
          });
          if (!live.current) return;
          persisted = saved.facts;
          setFacts(persisted);
        }
        if (persisted.detectionMethod === "manual") {
          notice("info", "已保留手动指定的引擎；本次扫描结果仅作参考，可在下方重新保存手动指定");
        } else {
          notice("ok", "已按真实文件特征识别引擎并保存");
        }
      }
      if (live.current) await reload();
    } catch (e) {
      notice("error", errorMessage(e));
    } finally {
      locked.current = false;
      if (live.current) setSaving(false);
    }
  }

  async function saveManualEngine() {
    if (locked.current || readonlyRef.current) return;
    locked.current = true;
    setSaving(true);
    try {
      await api.gameProjectFactsSave({
        projectId,
        engine: manualEngine,
        detectionMethod: "manual",
        evidence: "用户手动指定",
        engineVersion: manualVersion || null,
      });
      notice("ok", "已保存手动指定的引擎类型");
      if (live.current) await reload();
    } catch (e) {
      notice("error", errorMessage(e));
    } finally {
      locked.current = false;
      if (live.current) setSaving(false);
    }
  }

  if (kind !== "game") {
    return (
      <div className="ws-state" role="status" data-tone="error">
        游戏资源模块仅对游戏项目开放。
      </div>
    );
  }

  return (
    <div className="ws-game" data-testid="game-assets-panel">
      {archived && (
        <div className="ws-state" role="status" data-tone="warn">
          项目已归档：以下内容只读，不能新增或修改。
        </div>
      )}
      {error && (
        <div className="ws-state" role="alert" data-tone="error">
          <AlertTriangle size={13} aria-hidden="true" />
          <span className="ws-flex">{error}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void reload()}>
            重试
          </button>
        </div>
      )}

      <GameAssetRegistry projectId={projectId} readonly={readonly} items={items} itemsLoaded={itemsLoaded} onNotice={notice} />

      {/* 引擎识别 */}
      <section className="ws-card" aria-label="引擎识别">
        <h3 className="ws-subhead">引擎识别</h3>
        {loading && !detection ? (
          <div className="ws-empty">加载中…</div>
        ) : (
          <>
            <div className="ws-row">
              <span className="ws-flex">
                识别结果：
                <span className="ws-badge" data-testid="game-engine-badge">
                  {facts?.engine ? engineLabel(facts.engine) : detection ? engineLabel(detection.engine) : "—"}
                </span>
                {facts && (
                  <span className="ws-badge ws-badge-soft" data-testid="game-facts-method">
                    {facts.detectionMethod === "manual" ? "手动指定" : "自动识别"}
                    {facts.engineVersion ? ` · ${facts.engineVersion}` : ""}
                  </span>
                )}
              </span>
              {!readonly && (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  disabled={saving}
                  onClick={() => void runDetectAndPersist()}
                >
                  <RefreshCw size={13} aria-hidden="true" /> 重新识别
                </button>
              )}
            </div>
            {detection && detection.evidence.length > 0 && (
              <div className="ws-meta">
                特征证据：{detection.evidence.map((e) => `「${e}」`).join("、")}
              </div>
            )}
            {detection && detection.conflicts.length > 0 && (
              <div className="ws-state" data-tone="warn" data-testid="game-detect-conflicts">
                <AlertTriangle size={12} aria-hidden="true" />
                <span>
                  检测到多引擎标记冲突：{detection.conflicts.join("、")}；当前按优先级暂判为
                  {engineLabel(detection.engine)}，请核对后手动指定。
                </span>
              </div>
            )}
            {facts && detection && facts.engine !== detection.engine && (
              <div className="ws-meta">
                本次扫描建议：{engineLabel(detection.engine)}（未覆盖已保存的
                {facts.detectionMethod === "manual" ? "手动指定" : "自动识别"}事实）
              </div>
            )}
            {detection && !detection.rootExists && (
              <div className="ws-state" data-tone="warn">
                项目根目录不存在；识别结果为未知，可在设置中重新指定路径。
              </div>
            )}
            {!readonly && (
              <div className="ws-form-row">
                <Select
                  ariaLabel="手动指定引擎"
                  value={manualEngine}
                  options={GAME_ENGINE_OPTIONS}
                  onChange={(v) => setManualEngine(v as GameEngine)}
                />
                <input
                  className="ws-input"
                  placeholder="引擎版本（可选）"
                  value={manualVersion}
                  onChange={(e) => setManualVersion(e.target.value)}
                />
                <button
                  type="button"
                  className="ws-btn"
                  disabled={saving}
                  onClick={() => void saveManualEngine()}
                >
                  保存手动指定
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="ws-card" aria-label="资源与制作事项">
        <h3 className="ws-subhead">资源与制作事项</h3>
        <p className="ws-meta">资源登记中可关联制作事项。事项的创建、编辑、分类与进度统一在制作事项中维护。</p>
        {itemsError && <div className="ws-state" role="alert" data-tone="error">制作事项读取失败：{itemsError}
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void reload()}>重试读取事项</button>
        </div>}
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void switchModule("items")}>前往制作事项</button>
      </section>

    </div>
  );
}

const GAME_ENGINE_OPTIONS = [
  { value: "unity", label: "Unity" },
  { value: "unreal", label: "Unreal" },
  { value: "godot", label: "Godot" },
  { value: "custom", label: "自定义引擎" },
  { value: "unknown", label: "未知" },
];
