//! 自 VaultPanel.tsx 原样拆出的子组件：VaultHome。

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ClipboardCopy, Clock3, Eye, EyeOff, FileKey2, Fingerprint, KeyRound, Lock, LockKeyhole, Pencil, Plus, Search, ShieldCheck, Trash2, X } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { ConfirmDialog, EmptyState } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { useWorkbenchPageActive } from "../../../lib/windowHost";
import { vaultApi, VaultRecordDetail } from "../../../lib/vault";
import { useVaultStore } from "../../../store/useVaultStore";
import { TYPE_OPTIONS, TYPE_LABEL, formatDate, mask } from "./shared";
import { CategoryRail } from "./CategoryRail";
import { RecordEditor } from "./RecordEditor";
import { VaultSettingsDialog } from "./VaultSettingsDialog";
import { RecoverySetupDialog } from "./RecoverySetupDialog";

export function VaultHome({ recoveryMode }: { recoveryMode: boolean }) {
  const status = useVaultStore((s) => s.status);
  const items = useVaultStore((s) => s.items);
  const categories = useVaultStore((s) => s.categories);
  const tags = useVaultStore((s) => s.tags);
  const detail = useVaultStore((s) => s.detail);
  const filter = useVaultStore((s) => s.filter);
  const query = useVaultStore((s) => s.query);
  const loading = useVaultStore((s) => s.loading);
  const error = useVaultStore((s) => s.error);
  const lastCopied = useVaultStore((s) => s.lastCopied);
  const settings = useVaultStore((s) => s.settings);
  const setFilter = useVaultStore((s) => s.setFilter);
  const setQuery = useVaultStore((s) => s.setQuery);
  const selectRecord = useVaultStore((s) => s.selectRecord);
  const clearDetail = useVaultStore((s) => s.clearDetail);
  const toggleFieldReveal = useVaultStore((s) => s.toggleFieldReveal);
  const copyField = useVaultStore((s) => s.copyField);
  const clearClipboard = useVaultStore((s) => s.clearClipboard);
  const toggleFavorite = useVaultStore((s) => s.toggleFavorite);
  const deleteRecord = useVaultStore((s) => s.deleteRecord);
  const lock = useVaultStore((s) => s.lock);

  const [editor, setEditor] = useState<{ mode: "create" } | { mode: "edit"; detail: VaultRecordDetail } | null>(
    null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [recoverySetup, setRecoverySetup] = useState(recoveryMode);
  const [notice, setNotice] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(0);
  const pageActive = useWorkbenchPageActive();

  // 敏感字段展开后按 revealSecs 自动收起；设置为 0 时后端已归一为 30 秒。
  const revealedKey = useMemo(
    () =>
      detail
        ? detail.fields
            .filter((field) => field.revealed)
            .map((field) => field.id)
            .join("|")
        : "",
    [detail],
  );

  useEffect(() => {
    if (!detail || !revealedKey) return;
    const secs = Math.max(1, settings?.revealSecs ?? 30);
    const timer = window.setTimeout(() => {
      const current = useVaultStore.getState().detail;
      if (current?.id === detail.id) {
        void selectRecord(detail.id, []);
      }
    }, secs * 1000);
    return () => window.clearTimeout(timer);
  }, [detail, revealedKey, settings?.revealSecs, selectRecord]);

  // 页面切走后不在 Store/DOM 里保留已展开的详情；返回时需要重新选择记录。
  useEffect(() => {
    if (pageActive === false) clearDetail();
  }, [pageActive, clearDetail]);

  useEffect(() => {
    if (!lastCopied) {
      setRemaining(0);
      return;
    }
    setRemaining(lastCopied.clearedAfterSecs);
    const timer = window.setInterval(() => {
      setRemaining((value) => Math.max(0, value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lastCopied]);

  const typeFilters = useMemo(
    () =>
      TYPE_OPTIONS.map((option) => ({
        ...option,
        count: items.filter((item) => item.type === option.value).length,
      })),
    [items],
  );

  const copy = useCallback(
    async (recordId: string, fieldId: string) => {
      try {
        await copyField(recordId, fieldId);
        setNotice("已复制到剪贴板，到期后自动清除");
      } catch (e) {
        setNotice(errorMessage(e));
      }
    },
    [copyField],
  );

  return (
    <div className="vault-shell vault-home">
      <header className="vault-topbar ui-page-boundary">
        <div className="vault-brand">
          <span className="vault-brand-mark">
            <ShieldCheck size={18} />
          </span>
          <div>
            <h1>安全保险箱</h1>
            <span className="vault-muted">
              {status?.recordCount ?? items.length} 条记录 · 独立加密库
            </span>
          </div>
        </div>
        <div className="vault-topbar-actions">
          <div className="vault-search">
            <Search size={15} />
            <input
              className="input"
              placeholder="搜索标题、账号、网址、备注…"
              value={query}
              onChange={(event) => void setQuery(event.target.value)}
              aria-label="搜索保险箱"
            />
            {query ? (
              <button type="button" className="icon-btn sm" onClick={() => void setQuery("")}>
                <X size={13} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => setEditor({ mode: "create" })}
            disabled={recoveryMode}
            data-tip="新建记录"
          >
            <Plus size={15} /> 新建
          </button>
          <button type="button" className="btn ghost" onClick={() => setSettingsOpen(true)}>
            <ShieldCheck size={15} /> 安全设置
          </button>
          <button type="button" className="btn ghost" onClick={() => void lock()}>
            <Lock size={15} /> 锁定
          </button>
        </div>
      </header>

      {recoveryMode ? (
        <div className="vault-banner warning">
          <Fingerprint size={16} />
          <span>恢复模式：当前可以查看全部记录，但写入操作已禁用。请先设置新的主密码。</span>
          <button type="button" className="btn sm primary" onClick={() => setRecoverySetup(true)}>
            设置新主密码
          </button>
        </div>
      ) : null}

      {lastCopied ? (
        <div className="vault-banner info">
          <Clock3 size={15} />
          <span>
            剪贴板将在 <strong>{remaining}</strong> 秒后自动清除。若期间复制了其他内容，Task Dock
            不会覆盖它。
          </span>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              void clearClipboard();
              setNotice("已请求清除；若内容已被替换则不会写入");
            }}
          >
            立即清除
          </button>
        </div>
      ) : null}

      {error ? <div className="vault-banner danger">{error}</div> : null}
      {notice ? (
        <div className="vault-banner info" onAnimationEnd={() => setNotice(null)}>
          {notice}
        </div>
      ) : null}

      <div className="vault-body">
        <aside className="vault-rail">
          <nav aria-label="保险箱筛选">
            <button
              type="button"
              className={filter.kind === "all" ? "vault-filter active" : "vault-filter"}
              onClick={() => void setFilter({ kind: "all" })}
            >
              <LockKeyhole size={15} /> 全部记录 <span>{items.length}</span>
            </button>
            <button
              type="button"
              className={filter.kind === "favorite" ? "vault-filter active" : "vault-filter"}
              onClick={() => void setFilter({ kind: "favorite" })}
            >
              <Check size={15} /> 收藏
            </button>
            {TYPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={
                  filter.kind === "type" && filter.value === option.value
                    ? "vault-filter active"
                    : "vault-filter"
                }
                onClick={() => void setFilter({ kind: "type", value: option.value })}
              >
                <FileKey2 size={15} /> {option.label}
                <span>{typeFilters.find((f) => f.value === option.value)?.count ?? 0}</span>
              </button>
            ))}
          </nav>
          <CategoryRail
            title="自定义分类"
            rows={categories}
            active={filter.kind === "category" ? filter.value : undefined}
            onSelect={(id) => void setFilter({ kind: "category", value: id })}
          />
          <CategoryRail
            title="标签"
            rows={tags}
            active={filter.kind === "tag" ? filter.value : undefined}
            onSelect={(id) => void setFilter({ kind: "tag", value: id })}
          />
        </aside>

        <main className="vault-list" aria-busy={loading}>
          {loading ? <div className="vault-list-loading"><Spinner size={18} /></div> : null}
          {!loading && items.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck size={26} />}
              title={query ? "没有匹配的记录" : "还没有记录"}
              hint={
                query
                  ? "搜索只匹配标题、账号、网址、备注和标签名，不读取加密字段值。"
                  : "新建第一条记录，保存账号、密钥或恢复资料。"
              }
            />
          ) : null}
          {items.map((item) => (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              className={detail?.id === item.id ? "vault-item active" : "vault-item"}
              onClick={() => void selectRecord(item.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  void selectRecord(item.id);
                }
              }}
            >
              <span className="vault-item-icon">
                {item.type === "license" ? <FileKey2 size={17} /> : item.type === "api_key" ? <KeyRound size={17} /> : <LockKeyhole size={17} />}
              </span>
              <span className="vault-item-main">
                <strong>{item.title}</strong>
                <span className="vault-muted">
                  {item.username || item.url || item.platform || TYPE_LABEL[item.type]}
                </span>
              </span>
              <span className="vault-item-side">
                <span className="vault-type">{TYPE_LABEL[item.type]}</span>
                {item.tagNames.map((tag) => (
                  <span key={tag} className="vault-tag">{tag}</span>
                ))}
              </span>
              <button
                type="button"
                className="icon-btn sm vault-star"
                aria-label={item.favorite ? "取消收藏" : "收藏"}
                onClick={(event) => {
                  event.stopPropagation();
                  void toggleFavorite(item.id);
                }}
              >
                <Check size={13} className={item.favorite ? "vault-star-on" : "vault-star-off"} />
              </button>
            </div>
          ))}
        </main>

        <aside className="vault-detail" aria-label="记录详情">
          {!detail ? (
            <div className="vault-detail-empty">
              <Lock size={22} />
              <p>选择一条记录查看详情</p>
              <span>敏感字段默认隐藏，需要主动展开。</span>
            </div>
          ) : (
            <article>
              <header>
                <div>
                  <span className="vault-type">{TYPE_LABEL[detail.type]}</span>
                  <h2>{detail.title}</h2>
                </div>
                <div className="vault-detail-actions">
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="编辑"
                    onClick={async () => {
                      try {
                        const full = await vaultApi.getRecord(
                          detail.id,
                          detail.fields.map((field) => field.id),
                        );
                        setEditor({ mode: "edit", detail: full });
                      } catch (e) {
                        setNotice(errorMessage(e));
                      }
                    }}
                    disabled={recoveryMode}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="删除"
                    onClick={() => setConfirmDelete(detail.id)}
                    disabled={recoveryMode}
                  >
                    <Trash2 size={14} />
                  </button>
                  <button type="button" className="icon-btn sm" aria-label="关闭详情" onClick={clearDetail}>
                    <X size={14} />
                  </button>
                </div>
              </header>
              <dl className="vault-meta">
                {detail.username ? (
                  <>
                    <dt>用户名</dt>
                    <dd>
                      {detail.username}
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label="复制用户名"
                        onClick={() => {
                          void navigator.clipboard.writeText(detail.username);
                          setNotice("已复制用户名");
                        }}
                      >
                        <ClipboardCopy size={13} />
                      </button>
                    </dd>
                  </>
                ) : null}
                {detail.email ? (
                  <>
                    <dt>邮箱</dt>
                    <dd>{detail.email}</dd>
                  </>
                ) : null}
                {detail.url ? (
                  <>
                    <dt>登录地址</dt>
                    <dd className="vault-url">{detail.url}</dd>
                  </>
                ) : null}
                {detail.platform ? (
                  <>
                    <dt>所属平台</dt>
                    <dd>{detail.platform}</dd>
                  </>
                ) : null}
                {detail.categoryName ? (
                  <>
                    <dt>分类</dt>
                    <dd>{detail.categoryName}</dd>
                  </>
                ) : null}
                <dt>最近使用</dt>
                <dd>{formatDate(detail.lastUsedAt)}</dd>
                <dt>更新时间</dt>
                <dd>{formatDate(detail.updatedAt)}</dd>
              </dl>

              {detail.fields.length ? (
                <section className="vault-fields">
                  {detail.fields.map((field) => (
                    <div key={field.id} className="vault-field">
                      <div className="vault-field-head">
                        <span>{field.label}</span>
                        <span className="vault-field-actions">
                          <button
                            type="button"
                            className="icon-btn sm"
                            aria-label={field.revealed ? "隐藏字段" : "显示字段"}
                            onClick={() => void toggleFieldReveal(field.id)}
                          >
                            {field.revealed ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                          <button
                            type="button"
                            className="icon-btn sm"
                            aria-label="复制字段"
                            onClick={() => void copy(detail.id, field.id)}
                          >
                            <ClipboardCopy size={14} />
                          </button>
                        </span>
                      </div>
                      <div className={field.revealed ? "vault-field-value revealed" : "vault-field-value"}>
                        {field.revealed ? (
                          <pre>{field.value}</pre>
                        ) : (
                          <span aria-label="已隐藏">{mask("x".repeat(Math.min(detail.title.length + 8, 40)))}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </section>
              ) : null}

              {detail.note ? (
                <section className="vault-note">
                  <h3>备注</h3>
                  <p>{detail.note}</p>
                </section>
              ) : null}
            </article>
          )}
        </aside>
      </div>

      <RecordEditor
        open={editor !== null}
        initial={editor?.mode === "edit" ? editor.detail : null}
        categories={categories}
        tags={tags}
        disabled={recoveryMode}
        onClose={() => setEditor(null)}
        onSaved={() => {
          setEditor(null);
          setNotice("已保存");
        }}
      />

      <ConfirmDialog
        open={confirmDelete !== null}
        title="删除这条记录？"
        detail="记录会立即从列表移除并写入审计；删除不会自动清除备份中的历史副本。"
        confirmLabel="删除"
        danger
        onConfirm={() => {
          const id = confirmDelete;
          setConfirmDelete(null);
          if (id) void deleteRecord(id);
        }}
        onCancel={() => setConfirmDelete(null)}
      />

      <VaultSettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onDeleted={() => {
          useVaultStore.getState().resetAfterLock();
          void useVaultStore.getState().refreshAll();
        }}
      />

      <RecoverySetupDialog
        open={recoverySetup}
        onClose={() => setRecoverySetup(false)}
        onDone={() => {
          setRecoverySetup(false);
          void useVaultStore.getState().refreshAll();
        }}
      />
    </div>
  );
}
