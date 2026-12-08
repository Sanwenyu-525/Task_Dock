import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import Select from "../../../../components/ui/Select";
import { errorMessage } from "../../../../lib/errors";
import { gameContentSave } from "../ipc";
import {
  GAME_CONTENT_TYPES,
  GAME_CONTENT_LIFECYCLES,
  GAME_CONTENT_DESIGN_STATUSES,
  GAME_CONTENT_IMPLEMENTATION_STATUSES,
  GAME_CONTENT_VERIFICATION_STATUSES,
  GAME_CONTENT_FIELD_GROUPS,
  gameContentTypeLabel,
  validateGameContentParameterRows,
  type GameContentObjectType,
  type GameContentLifecycle,
  type GameContentDesignStatus,
  type GameContentImplementationStatus,
  type GameContentVerificationStatus,
  type GameContentObject,
  type GameContentDetail,
} from "../types";
import ContentParameterEditor from "./ContentParameterEditor";
import {
  emptyForm,
  formFromObject,
  pickTypeFields,
  type ContentForm,
} from "./contentForm";

export default function ContentEditor({
  projectId,
  object,
  parameters,
  objects,
  onSaved,
  onCancel,
  onBusyChange,
}: {
  projectId: string;
  object?: GameContentObject;
  parameters?: GameContentDetail["parameters"];
  objects: GameContentObject[];
  onSaved: (object: GameContentObject) => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [form, setForm] = useState<ContentForm | null>(() =>
    object ? formFromObject(object, parameters) : emptyForm(),
  );
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const parentOptions = objects
    .filter((row) => row.objectType === "system" && row.id !== object?.id)
    .map((row) => ({ value: row.id, label: row.name }));
  const fieldGroups = GAME_CONTENT_FIELD_GROUPS[form?.objectType ?? "system"];
  async function handleSave() {
    if (!form || saving) return;
    const name = form.name.trim();
    if (!name) {
      setActionError("对象名称不能为空");
      return;
    }
    if (form.objectType === "mechanic") {
      const parameterError = validateGameContentParameterRows(
        form.parameterRows,
      );
      if (parameterError) {
        setActionError(parameterError);
        return;
      }
    }
    setSaving(true);
    onBusyChange(true);
    setActionError(null);
    try {
      const saved = await gameContentSave({
        projectId,
        id: form.mode === "edit" ? (form.id ?? null) : null,
        objectType: form.objectType,
        name,
        slug: form.slug.trim() || null,
        summary: form.summary.trim() || null,
        parentObjectId: form.parentObjectId || null,
        lifecycleStatus: form.lifecycleStatus,
        designStatus: form.designStatus,
        implementationStatus: form.implementationStatus,
        verificationStatus: form.verificationStatus,
        sortOrder: Number(form.sortOrder) || 0,
        expectedRevision: form.mode === "edit" ? (form.revision ?? null) : null,
        fields: pickTypeFields(form),
        parameterRows: form.objectType === "mechanic" ? form.parameterRows : [],
      });
      onSaved(saved);
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }

  const formBody = form ? (
    <div className="gc-form" aria-label="内容对象表单">
      <div className="gc-form-title">
        <h3>{gameContentTypeLabel(form.objectType)}设计</h3>
        <p className="gc-muted">
          {form.objectType === "system"
            ? "写清系统目标、玩家体验、规则与依赖；参数化数值请落到机制参数表。"
            : form.objectType === "mechanic"
              ? "写清触发、前置、状态规则与失败分支；所有数值必须带单位与范围。"
              : form.objectType === "level"
                ? "写清关卡目标、流程、入口出口、门禁与奖励；实现与验证状态分开记录。"
                : "写清角色定位、动机与背景；通过使用机制和依赖关系关联玩法，不把角色当作制作事项。"}
        </p>
      </div>
      <div className="gc-form-grid">
        <label>
          <span>类型</span>
          <Select
            ariaLabel="对象类型"
            value={form.objectType}
            disabled={form.mode === "edit"}
            options={GAME_CONTENT_TYPES.map((type) => ({
              value: type.value,
              label: type.label,
            }))}
            onChange={(value) =>
              setForm((prev) =>
                prev
                  ? {
                      ...prev,
                      objectType: value as GameContentObjectType,
                      fields: {},
                      parentObjectId: "",
                    }
                  : prev,
              )
            }
            size="sm"
          />
        </label>
        <label>
          <span>名称</span>
          <input
            value={form.name}
            maxLength={240}
            aria-label="对象名称"
            onChange={(event) =>
              setForm((prev) =>
                prev ? { ...prev, name: event.target.value } : prev,
              )
            }
          />
        </label>
        <label>
          <span>定位名（可选）</span>
          <input
            value={form.slug}
            maxLength={120}
            placeholder="小写字母、数字、- 和 _"
            aria-label="对象定位名"
            onChange={(event) =>
              setForm((prev) =>
                prev ? { ...prev, slug: event.target.value } : prev,
              )
            }
          />
        </label>
        <label>
          <span>生命周期</span>
          <Select
            ariaLabel="生命周期状态"
            value={form.lifecycleStatus}
            options={GAME_CONTENT_LIFECYCLES.filter(
              (item) => item.value !== "archived",
            ).map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) =>
              setForm((prev) =>
                prev
                  ? { ...prev, lifecycleStatus: value as GameContentLifecycle }
                  : prev,
              )
            }
            size="sm"
          />
        </label>
        {form.objectType === "mechanic" ? (
          <label>
            <span>所属系统（可选）</span>
            <Select
              ariaLabel="所属系统"
              value={form.parentObjectId || null}
              options={[{ value: "", label: "不指定" }, ...parentOptions]}
              onChange={(value) =>
                setForm((prev) =>
                  prev ? { ...prev, parentObjectId: value } : prev,
                )
              }
              size="sm"
            />
          </label>
        ) : null}
        <label>
          <span>排序</span>
          <input
            type="number"
            value={form.sortOrder}
            aria-label="排序"
            onChange={(event) =>
              setForm((prev) =>
                prev ? { ...prev, sortOrder: event.target.value } : prev,
              )
            }
          />
        </label>
      </div>

      <section className="gc-status-editor" aria-label="研发状态">
        <h4>
          研发状态
          <span className="gc-muted">
            三态独立：设计定稿、实现完成、验证通过互不替代
          </span>
        </h4>
        <div className="gc-status-grid">
          <label>
            <span>设计</span>
            <Select
              ariaLabel="设计状态"
              value={form.designStatus}
              options={GAME_CONTENT_DESIGN_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev
                    ? {
                        ...prev,
                        designStatus: value as GameContentDesignStatus,
                      }
                    : prev,
                )
              }
              size="sm"
            />
          </label>
          <label>
            <span>实现</span>
            <Select
              ariaLabel="实现状态"
              value={form.implementationStatus}
              options={GAME_CONTENT_IMPLEMENTATION_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev
                    ? {
                        ...prev,
                        implementationStatus:
                          value as GameContentImplementationStatus,
                      }
                    : prev,
                )
              }
              size="sm"
            />
          </label>
          <label>
            <span>验证</span>
            <Select
              ariaLabel="验证状态"
              value={form.verificationStatus}
              options={GAME_CONTENT_VERIFICATION_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev
                    ? {
                        ...prev,
                        verificationStatus:
                          value as GameContentVerificationStatus,
                      }
                    : prev,
                )
              }
              size="sm"
            />
          </label>
        </div>
      </section>

      <label className="gc-form-full">
        <span>摘要</span>
        <textarea
          value={form.summary}
          maxLength={1000}
          rows={2}
          aria-label="对象摘要"
          onChange={(event) =>
            setForm((prev) =>
              prev ? { ...prev, summary: event.target.value } : prev,
            )
          }
        />
      </label>

      {fieldGroups.map((group) => (
        <label key={group.key} className="gc-form-full">
          <span>{group.label}</span>
          <textarea
            value={(form.fields[group.key] as string) ?? ""}
            rows={group.multiline ? 3 : 1}
            maxLength={4000}
            aria-label={group.label}
            onChange={(event) =>
              setForm((prev) =>
                prev
                  ? {
                      ...prev,
                      fields: {
                        ...prev.fields,
                        [group.key]: event.target.value,
                      },
                    }
                  : prev,
              )
            }
          />
        </label>
      ))}

      {form.objectType === "mechanic" && (
        <ContentParameterEditor
          rows={form.parameterRows}
          disabled={saving}
          onChange={(parameterRows) =>
            setForm((prev) => (prev ? { ...prev, parameterRows } : prev))
          }
        />
      )}

      <div className="gc-form-actions">
        <button
          type="button"
          className="ws-btn ws-btn-primary"
          onClick={handleSave}
          disabled={saving}
        >
          {saving
            ? "保存中…"
            : form.mode === "create"
              ? "创建对象"
              : "保存修改"}
        </button>
        <button
          type="button"
          className="ws-btn"
          onClick={onCancel}
          disabled={saving}
        >
          取消
        </button>
      </div>
    </div>
  ) : null;

  return (
    <>
      {actionError && (
        <div
          className="gc-alert"
          role="alert"
          data-testid="game-content-action-error"
        >
          <AlertTriangle size={14} />
          <span>{actionError}</span>
        </div>
      )}
      {formBody}
    </>
  );
}
