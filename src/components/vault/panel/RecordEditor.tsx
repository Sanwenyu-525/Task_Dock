//! 自 VaultPanel.tsx 原样拆出的子组件：RecordEditor。

import { useEffect, useState, FormEvent } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { Dialog, Select } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { VaultCategory, VaultRecordDetail, VaultRecordDraft, VaultRecordType, VaultSecretField } from "../../../lib/vault";
import { useVaultStore } from "../../../store/useVaultStore";
import { TYPE_OPTIONS, DEFAULT_FIELDS, newId } from "./shared";

export function RecordEditor({
  open,
  initial,
  categories,
  tags,
  disabled,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: VaultRecordDetail | null;
  categories: VaultCategory[];
  tags: VaultCategory[];
  disabled: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<VaultRecordType>("password");
  const [title, setTitle] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [url, setUrl] = useState("");
  const [platform, setPlatform] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [favorite, setFavorite] = useState(false);
  const [note, setNote] = useState("");
  const [fields, setFields] = useState<VaultSecretField[]>(DEFAULT_FIELDS.password);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createRecord = useVaultStore((s) => s.createRecord);
  const updateRecord = useVaultStore((s) => s.updateRecord);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (initial) {
      setType(initial.type);
      setTitle(initial.title);
      setUsername(initial.username);
      setEmail(initial.email);
      setUrl(initial.url);
      setPlatform(initial.platform);
      setCategoryId(initial.categoryId);
      setTagIds(initial.tagIds);
      setFavorite(initial.favorite);
      setNote(initial.note);
      setFields(
        initial.fields.map((field) => ({
          id: field.id,
          label: field.label,
          kind: field.kind,
          encoding: "utf8",
          value: field.value,
        })),
      );
    } else {
      setType("password");
      setTitle("");
      setUsername("");
      setEmail("");
      setUrl("");
      setPlatform("");
      setCategoryId("");
      setTagIds([]);
      setFavorite(false);
      setNote("");
      setFields(DEFAULT_FIELDS.password.map((field) => ({ ...field })));
    }
  }, [open, initial]);

  function changeType(next: VaultRecordType) {
    setType(next);
    if (!initial) setFields(DEFAULT_FIELDS[next].map((field) => ({ ...field })));
  }

  function updateField(id: string, patch: Partial<VaultSecretField>) {
    setFields((current) => current.map((field) => (field.id === id ? { ...field, ...patch } : field)));
  }

  function addField() {
    setFields((current) => [
      ...current,
      { id: newId("field"), label: "新字段", kind: "text", encoding: "utf8", value: "" },
    ]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    setBusy(true);
    setError(null);
    const draft: VaultRecordDraft = {
      type,
      title: title.trim(),
      username,
      email,
      url,
      platform,
      categoryId,
      tagIds,
      favorite,
      note,
      fields,
    };
    try {
      if (initial) {
        await updateRecord(initial.id, initial.rev, draft);
      } else {
        await createRecord(draft);
      }
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={initial ? "编辑记录" : "新建记录"}
      size="lg"
      panelClassName="vault-editor"
      footer={
        <>
          <button type="submit" form="vault-record-form" className="btn primary" disabled={busy}>
            {busy ? <Spinner size={14} /> : <Check size={14} />}
            保存
          </button>
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
        </>
      }
    >
      <form id="vault-record-form" className="vault-form" onSubmit={submit}>
        {error ? <div className="vault-error">{error}</div> : null}
        <div className="vault-editor-grid">
          <label className="vault-label">
            类型
            <Select
              value={type}
              onChange={(value) => changeType(value as VaultRecordType)}
              options={TYPE_OPTIONS}
              disabled={Boolean(initial)}
            />
          </label>
          <label className="vault-label">
            标题
            <input
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              required
              autoFocus
            />
          </label>
        </div>
        <div className="vault-editor-grid">
          <label className="vault-label">
            用户名
            <input className="input" value={username} onChange={(event) => setUsername(event.target.value)} />
          </label>
          <label className="vault-label">
            邮箱
            <input className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
        </div>
        <div className="vault-editor-grid">
          <label className="vault-label">
            登录地址
            <input className="input" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <label className="vault-label">
            所属平台
            <input className="input" value={platform} onChange={(event) => setPlatform(event.target.value)} />
          </label>
        </div>
        <div className="vault-editor-grid">
          <label className="vault-label">
            分类
            <Select
              value={categoryId}
              onChange={setCategoryId}
              options={[
                { value: "", label: "未分类" },
                ...categories.map((category) => ({ value: category.id, label: category.name })),
              ]}
            />
          </label>
          <div className="vault-label">
            标签
            <div className="vault-tag-picker">
              {tags.length === 0 ? <span className="vault-muted">可在安全设置中创建标签</span> : null}
              {tags.map((tag) => (
                <label key={tag.id} className="vault-chip">
                  <input
                    type="checkbox"
                    checked={tagIds.includes(tag.id)}
                    onChange={(event) =>
                      setTagIds((current) =>
                        event.target.checked
                          ? [...current, tag.id]
                          : current.filter((id) => id !== tag.id),
                      )
                    }
                  />
                  {tag.name}
                </label>
              ))}
            </div>
          </div>
        </div>

        <section className="vault-editor-fields">
          <div className="vault-section-head">
            <h3>敏感字段</h3>
            <button type="button" className="btn sm ghost" onClick={addField}>
              <Plus size={13} /> 自定义字段
            </button>
          </div>
          <p className="vault-footnote">
            字段值会一起进入 AES-256-GCM 加密范围；SSH 私钥等多行文本按原文保存。
          </p>
          {fields.map((field) => (
            <div key={field.id} className="vault-field-editor">
              <div className="vault-field-editor-head">
                <input
                  className="input"
                  value={field.label}
                  aria-label="字段名称"
                  onChange={(event) => updateField(field.id, { label: event.target.value })}
                  maxLength={80}
                />
                <Select
                  value={field.kind}
                  onChange={(value) => updateField(field.id, { kind: value as VaultSecretField["kind"] })}
                  options={[
                    { value: "password", label: "密码型" },
                    { value: "text", label: "单行文本" },
                    { value: "multiline", label: "多行文本" },
                    { value: "date", label: "日期" },
                    { value: "number", label: "数字" },
                  ]}
                />
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="删除字段"
                  onClick={() => setFields((current) => current.filter((f) => f.id !== field.id))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              {field.kind === "multiline" ? (
                <textarea
                  className="input vault-field-textarea"
                  value={field.value}
                  rows={4}
                  onChange={(event) => updateField(field.id, { value: event.target.value })}
                />
              ) : (
                <input
                  className="input"
                  type={field.kind === "password" ? "password" : field.kind === "date" ? "date" : "text"}
                  value={field.value}
                  onChange={(event) => updateField(field.id, { value: event.target.value })}
                />
              )}
            </div>
          ))}
        </section>

        <label className="vault-label">
          备注（不用于搜索之外的自动处理）
          <textarea
            className="input"
            value={note}
            rows={3}
            maxLength={4000}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <label className="vault-check">
          <input
            type="checkbox"
            checked={favorite}
            onChange={(event) => setFavorite(event.target.checked)}
          />
          收藏这条记录
        </label>
      </form>
    </Dialog>
  );
}
