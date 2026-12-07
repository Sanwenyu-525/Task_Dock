import { useMemo, useState } from "react";
import { errorMessage } from "../../../../lib/errors";
import { Link2, Trash2 } from "lucide-react";
import Select from "../../../../components/ui/Select";
import { gameContentRelationCreate, gameContentRelationDelete } from "../ipc";
import {
  GAME_CONTENT_FIELD_GROUPS,
  GAME_CONTENT_RELATIONS,
  gameContentParameterTypeLabel,
  gameContentRelationLabel,
  gameContentTypeLabel,
  type GameContentDetail,
  type GameContentObject,
  type GameContentRelationType,
} from "../types";

export default function ContentDesignSheet({
  detail,
  objects,
  readonly,
  navigationBusy,
  onOpenObject,
  onChanged,
  onBusyChange,
}: {
  detail: GameContentDetail;
  objects: GameContentObject[];
  readonly: boolean;
  navigationBusy: boolean;
  onOpenObject: (id: string) => void;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const projectId = detail.object.projectId;
  const [relationType, setRelationType] =
    useState<GameContentRelationType>("uses_mechanic");
  const [relationTarget, setRelationTarget] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const relationTargetOptions = useMemo(() => {
    const selfId = detail.object.id;
    return objects
      .filter((row) => row.id !== selfId)
      .map((row) => ({
        value: row.id,
        label: `${row.name}（${gameContentTypeLabel(row.objectType)}）`,
      }));
  }, [objects, detail]);

  async function handleCreateRelation() {
    if (!detail || !relationTarget) {
      setActionError("请选择关系目标对象");
      return;
    }
    if (saving) return;
    setSaving(true);
    onBusyChange(true);
    setActionError(null);
    try {
      await gameContentRelationCreate({
        projectId,
        sourceObjectId: detail.object.id,
        targetObjectId: relationTarget,
        relationType,
      });
      setRelationTarget("");
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }

  async function handleDeleteRelation(id: string) {
    if (saving) return;
    setSaving(true);
    onBusyChange(true);
    setActionError(null);
    try {
      await gameContentRelationDelete(id);
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }

  return (
    <>
      {actionError && (
        <p className="gc-alert" role="alert">
          {actionError}
        </p>
      )}
      <section className="gc-section" aria-label="对象字段">
        {GAME_CONTENT_FIELD_GROUPS[detail.object.objectType].map((group) => {
          const value = detail.object.fields[group.key] as string;
          if (!value) return null;
          return (
            <div key={group.key} className="gc-field">
              <strong>{group.label}</strong>
              <p>{value}</p>
            </div>
          );
        })}
        {GAME_CONTENT_FIELD_GROUPS[detail.object.objectType].every(
          (group) => !(detail.object.fields[group.key] as string),
        ) ? (
          <p className="gc-muted">还没有填写本类型的结构化字段。</p>
        ) : null}
      </section>

      {detail.object.objectType === "mechanic" ? (
        <section className="gc-section" aria-label="机制参数表">
          <h4>
            机制参数
            <span className="gc-muted">
              共 {detail.parameters.length} 项设计值
            </span>
          </h4>
          {detail.parameters.length === 0 ? (
            <p className="gc-muted">
              还没有结构化参数；编辑对象可添加冷却、伤害、耐力等单位化设计值。
            </p>
          ) : (
            <ul
              className="gc-parameter-view"
              data-testid="game-content-parameters"
            >
              {detail.parameters.map((parameter) => (
                <li key={parameter.id}>
                  <div className="gc-parameter-view-head">
                    <span>
                      <strong>{parameter.displayName}</strong>
                      <span className="gc-muted"> · {parameter.key}</span>
                    </span>
                    <span className="gc-badge">
                      {gameContentParameterTypeLabel(parameter.valueType)}
                      {parameter.unit && parameter.unit !== "%"
                        ? ` · ${parameter.unit}`
                        : ""}
                    </span>
                  </div>
                  <div className="gc-parameter-view-meta">
                    默认 {parameter.defaultValue}
                    {parameter.unit === "%"
                      ? "%"
                      : parameter.unit
                        ? ` ${parameter.unit}`
                        : ""}
                    {parameter.minValue || parameter.maxValue
                      ? ` · 范围 ${parameter.minValue || "−∞"}–${parameter.maxValue || "+∞"}${parameter.unit === "%" ? "%" : parameter.unit ? ` ${parameter.unit}` : ""}`
                      : ""}
                  </div>
                  {parameter.formula ? (
                    <p className="gc-muted">公式：{parameter.formula}</p>
                  ) : null}
                  {parameter.designReason ? (
                    <p className="gc-muted">
                      设计理由：{parameter.designReason}
                    </p>
                  ) : null}
                  {parameter.verificationCriteria ? (
                    <p className="gc-muted">
                      验证标准：{parameter.verificationCriteria}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {detail.children.length > 0 ? (
        <section className="gc-section" aria-label="子对象">
          <h4>包含的机制</h4>
          <ul className="gc-children">
            {detail.children.map((child) => (
              <li key={child.id}>
                <button
                  type="button"
                  className="gc-link"
                  disabled={navigationBusy}
                  onClick={() => onOpenObject(child.id)}
                >
                  {child.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="gc-section" aria-label="语义关系">
        <h4>
          <Link2 size={14} /> 关系
        </h4>
        {detail.relations.length === 0 ? (
          <p className="gc-muted">
            还没有关系；M0 只开放「使用机制」和「依赖」。
          </p>
        ) : (
          <ul className="gc-relations">
            {detail.relations.map((edge) => {
              const outgoing = edge.sourceObjectId === detail.object.id;
              const other = objects.find(
                (row) =>
                  row.id ===
                  (outgoing ? edge.targetObjectId : edge.sourceObjectId),
              );
              return (
                <li key={edge.id} data-testid="game-content-relation">
                  <span className="gc-relation-label">
                    {gameContentRelationLabel(edge.relationType)}
                  </span>
                  <span>
                    {outgoing ? "→" : "←"}{" "}
                    {other
                      ? other.name
                      : outgoing
                        ? edge.targetObjectId
                        : edge.sourceObjectId}
                  </span>
                  {!readonly && detail.object.lifecycleStatus !== "archived" ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label="删除关系"
                      onClick={() => handleDeleteRelation(edge.id)}
                      disabled={saving}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {!readonly && detail.object.lifecycleStatus !== "archived" ? (
          <div className="gc-relation-form">
            <Select
              ariaLabel="关系类型"
              value={relationType}
              options={GAME_CONTENT_RELATIONS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setRelationType(value as GameContentRelationType)
              }
              size="sm"
            />
            <Select
              ariaLabel="关系目标对象"
              value={relationTarget || null}
              options={relationTargetOptions}
              placeholder="选择目标对象"
              onChange={setRelationTarget}
              size="sm"
            />
            <button
              type="button"
              className="ws-btn"
              onClick={handleCreateRelation}
              disabled={saving || !relationTarget}
            >
              添加关系
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
