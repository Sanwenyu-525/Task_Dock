//! 自 VaultPanel.tsx 原样拆出的子组件：SecurityTab。

import { useState } from "react";
import { X } from "lucide-react";
import { Select } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi, VaultCategory, VaultLockSettings } from "../../../lib/vault";
import { MasterPasswordDialog } from "./MasterPasswordDialog";
import { RegenerateRecoveryDialog } from "./RegenerateRecoveryDialog";
import { DeleteVaultDialog } from "./DeleteVaultDialog";

export function SecurityTab({
  draft,
  setDraft,
  categories,
  tags,
  onNotice,
  onError,
  onDeleted,
  onSave,
}: {
  draft: VaultLockSettings;
  setDraft: (next: VaultLockSettings) => void;
  categories: VaultCategory[];
  tags: VaultCategory[];
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onDeleted: () => void;
  onSave: () => Promise<void>;
}) {
  const [masterOpen, setMasterOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [newTag, setNewTag] = useState("");

  return (
    <div className="vault-settings-section">
      <h3>自动锁定</h3>
      <div className="vault-settings-grid">
        <label className="vault-label">
          闲置时长
          <Select
            value={String(draft.idleSecs)}
            onChange={(value) => setDraft({ ...draft, idleSecs: Number(value) })}
            options={[
              { value: "0", label: "立即锁定" },
              { value: "60", label: "1 分钟" },
              { value: "300", label: "5 分钟（推荐）" },
              { value: "600", label: "10 分钟" },
              { value: "1800", label: "30 分钟" },
            ]}
          />
        </label>
        <label className="vault-label">
          进入后台
          <Select
            value={String(draft.backgroundSecs)}
            onChange={(value) => setDraft({ ...draft, backgroundSecs: Number(value) })}
            options={[
              { value: "0", label: "立即锁定" },
              { value: "30", label: "30 秒" },
              { value: "60", label: "60 秒（推荐）" },
              { value: "180", label: "3 分钟" },
            ]}
          />
        </label>
        <label className="vault-label">
          剪贴板清除
          <Select
            value={String(draft.clipboardClearSecs)}
            onChange={(value) => setDraft({ ...draft, clipboardClearSecs: Number(value) })}
            options={[
              { value: "10", label: "10 秒" },
              { value: "30", label: "30 秒（推荐）" },
              { value: "60", label: "60 秒" },
              { value: "120", label: "120 秒" },
              { value: "300", label: "300 秒" },
            ]}
          />
        </label>
        <label className="vault-label">
          敏感内容保持展开
          <Select
            value={String(draft.revealSecs)}
            onChange={(value) => setDraft({ ...draft, revealSecs: Number(value) })}
            options={[
              { value: "30", label: "30 秒" },
              { value: "60", label: "60 秒" },
              { value: "120", label: "120 秒" },
            ]}
          />
        </label>
      </div>
      <p className="vault-footnote">
        后端每 2 秒检查一次闲置/后台时长；系统锁屏、窗口关闭与休眠由窗口事件直接锁定。
        前端计时器不作为安全机制。
      </p>
      <button type="button" className="btn primary" onClick={() => void onSave()}>
        保存锁定设置
      </button>

      <h3>分类与标签</h3>
      <div className="vault-inline">
        <input
          className="input"
          value={newCategory}
          placeholder="新分类名称（≤40 字符）"
          onChange={(event) => setNewCategory(event.target.value)}
        />
        <button
          type="button"
          className="btn sm"
          onClick={async () => {
            try {
              await vaultApi.createCategory(newCategory);
              setNewCategory("");
              onNotice("分类已创建");
            } catch (e) {
              onError(errorMessage(e));
            }
          }}
        >
          添加分类
        </button>
      </div>
      <div className="vault-chip-row">
        {categories.map((category) => (
          <span key={category.id} className="vault-chip">
            {category.name}
            <button
              type="button"
              className="icon-btn xs"
              aria-label={`删除分类 ${category.name}`}
              onClick={async () => {
                try {
                  const result = await vaultApi.deleteCategory(category.id, true);
                  onNotice(`已删除分类，影响 ${result.affectedRecords} 条记录`);
                } catch (e) {
                  onError(errorMessage(e));
                }
              }}
            >
              <X size={11} />
            </button>
          </span>
        ))}
      </div>
      <div className="vault-inline">
        <input
          className="input"
          value={newTag}
          placeholder="新标签名称（≤24 字符）"
          onChange={(event) => setNewTag(event.target.value)}
        />
        <button
          type="button"
          className="btn sm"
          onClick={async () => {
            try {
              await vaultApi.createTag(newTag);
              setNewTag("");
              onNotice("标签已创建");
            } catch (e) {
              onError(errorMessage(e));
            }
          }}
        >
          添加标签
        </button>
      </div>
      <div className="vault-chip-row">
        {tags.map((tag) => (
          <span key={tag.id} className="vault-chip">
            {tag.name}
            <button
              type="button"
              className="icon-btn xs"
              aria-label={`删除标签 ${tag.name}`}
              onClick={async () => {
                try {
                  const result = await vaultApi.deleteTag(tag.id);
                  onNotice(`已删除标签，影响 ${result.affectedRecords} 条记录`);
                } catch (e) {
                  onError(errorMessage(e));
                }
              }}
            >
              <X size={11} />
            </button>
          </span>
        ))}
      </div>

      <h3>主密码与恢复密钥</h3>
      <div className="vault-inline">
        <button type="button" className="btn" onClick={() => setMasterOpen(true)}>
          修改主密码
        </button>
        <button type="button" className="btn" onClick={() => setRecoveryOpen(true)}>
          重新生成恢复密钥
        </button>
      </div>
      <p className="vault-footnote">
        修改主密码只重新封装数据密钥，不会重新加密全部记录。重新生成恢复密钥后旧密钥立即失效。
      </p>

      <h3 className="danger">删除保险箱</h3>
      <p className="vault-footnote">
        删除会移除本机独立数据库与恢复密钥信封，<strong>不可撤销</strong>；普通任务与笔记不受影响。
      </p>
      <button type="button" className="btn danger" onClick={() => setDeleteOpen(true)}>
        删除本机保险箱
      </button>

      <MasterPasswordDialog
        open={masterOpen}
        onClose={() => setMasterOpen(false)}
        onDone={() => {
          setMasterOpen(false);
          onNotice("主密码已更新");
        }}
        onError={onError}
      />
      <RegenerateRecoveryDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        onDone={() => {
          setRecoveryOpen(false);
          onNotice("恢复密钥已重新生成；旧密钥已失效");
        }}
        onError={onError}
      />
      <DeleteVaultDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={onDeleted}
        onError={onError}
      />
    </div>
  );
}
