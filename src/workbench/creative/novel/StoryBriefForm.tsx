import { BookOpenText, CalendarClock, Info, PenLine, Target } from "lucide-react";
import { EmptyState, Select } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { STORY_BRIEF_STATUS_LABELS, type NovelStoryBrief } from "./storyPlanning";
import { Field, TagEditor } from "./shared";
import { BRIEF_HELP, BRIEF_STATUS_OPTIONS, SpbMetaRow } from "./StoryBriefHelp";
import { useStoryBriefEditor } from "./useStoryBriefEditor";
import { BriefNoteExcerpt } from "./BriefNoteExcerpt";
import { BriefAdoptionHistory } from "./BriefAdoptionHistory";
import { BRIEF_ADOPTION_FIELDS } from "./storyBriefIpc";

export function BriefForm({
  projectId,
  brief,
  revision,
  projectName,
  archived,
  onSaved,
  onNotice,
  onDirtyChange,
}: {
  projectId: string;
  brief: NovelStoryBrief | null;
  revision: number | undefined;
  projectName: string;
  archived: boolean;
  onSaved: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const {
    draft, setDraft, errors, saving, saveError, editing, beginEdit, discardEdits,
    dirty, save, conflict, missingVersion, adoptions, addAdoption, clearAdoption,
  } = useStoryBriefEditor({ projectId, brief, projectName, revision, archived, onSaved, onNotice, onDirtyChange });

  if (!brief && !editing) {
    return (
      <div className="novel-planning-body novel-spb-body">
        <EmptyState
          size="lg"
          framed={!archived}
          icon={<BookOpenText size={22} />}
          title="还没有故事企划"
          hint="故事企划保存创作定位与约束：书名、类型、目标读者，以及核心卖点、主题、基调、视角与时态。它不写正文，也不会覆盖章节内容。"
          action={
            archived ? undefined : (
              <button
                type="button"
                className="novel-btn"
                onClick={beginEdit}
              >
                <PenLine size={14} /> 创建企划
              </button>
            )
          }
        />
        {archived && (
          <p className="novel-meta">项目已归档，恢复为进行中后才能创建企划。</p>
        )}
      </div>
    );
  }

  return (
    <div className="novel-planning-body novel-spb-body">
      <div className="novel-planning-lead novel-spb-lead">
        <div className="novel-spb-lead-copy">
          <h2>故事企划</h2>
          <p className="novel-meta">
            创作定位与约束，不是正文；目标字数只保存在项目设置里，企划不建第二个目标值。
          </p>
        </div>
        <div className="novel-spb-lead-side">
          <span className="novel-spb-mode" data-mode={editing ? "edit" : "view"}>
            {editing ? (brief ? "编辑中" : "新建中") : "只读查看"}
          </span>
          <div className="novel-form-actions novel-spb-lead-actions">
            {editing && <BriefNoteExcerpt key={`excerpt-${projectId}`} projectId={projectId} draft={draft}
              disabled={archived || saving || conflict || missingVersion || adoptions.length >= 30}
              onChange={addAdoption} onNotice={onNotice} />}
            {brief && <BriefAdoptionHistory key={`adoptions-${projectId}`} projectId={projectId} />}
          </div>
        </div>
      </div>
      {conflict && <div className="novel-banner novel-banner-error" role="alert">故事企划已在其他位置更新。本地草稿已保留；可复制内容后取消编辑，再基于最新版本修改。</div>}
      {missingVersion && <div className="novel-banner novel-banner-error" role="alert">未取得企划版本，请刷新后再编辑。</div>}
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}

      {(saveError || conflict || missingVersion) && <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void onSaved()}>重新读取企划（保留草稿）</button>}
      {editing && adoptions.length > 0 && <section className="novel-spb-card" aria-label="待保存的摘录来源">
        <div className="novel-spb-card-body">
          <h3>待保存的摘录来源</h3>
          {adoptions.length >= 30 && <p className="novel-meta">本次最多保存 30 条来源。请先保存企划，再继续摘录。</p>}
          <ul className="novel-brief-note-list">
            {adoptions.map((adoption, index) => <li className="novel-brief-adoption-pending" key={index}>
              <div>
                <strong>{BRIEF_ADOPTION_FIELDS[adoption.field]} · {adoption.noteTitle || "未命名笔记"}</strong>
                <p className="novel-meta novel-brief-adoption-preview">{adoption.appliedText}</p>
                {!draft[adoption.field].includes(adoption.appliedText) && <p className="novel-meta">写入文字已修改</p>}
              </div>
              <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => clearAdoption(index)}>仅保留字段文字</button>
            </li>)}
          </ul>
        </div>
      </section>}

      <div className="novel-spb-grid">
        <div className="novel-spb-main">
          <section className="novel-spb-card" aria-label="基础信息">
            <header className="novel-spb-card-head">
              <Info size={15} />
              <div className="novel-spb-card-heading">
                <h3>基础信息</h3>
                <p className="novel-meta">书名、类型与目标读者；仅「作品名称」为必填。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <div className="novel-spb-row">
                  <Field label="作品名称（必填）" htmlFor="story-title" hint="最多 200 字">
                    <input
                      id="story-title"
                      className="novel-input"
                      value={draft.title}
                      required
                      aria-required="true"
                      disabled={archived || saving}
                      aria-invalid={Boolean(errors.title)}
                      onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                    />
                    {errors.title && <span className="novel-field-error">{errors.title}</span>}
                  </Field>
                  <Field label="作品类型" hint="逗号分隔，最多 20 项">
                    <TagEditor
                      tags={draft.genre}
                      disabled={archived || saving}
                      placeholder="例如：奇幻，成长，悬疑"
                      onChange={(genre) => setDraft({ ...draft, genre })}
                    />
                  </Field>
                </div>
                <div className="novel-spb-row">
                  <Field label="目标读者" htmlFor="story-audience" hint="选填，最多 200 字">
                    <input
                      id="story-audience"
                      className="novel-input"
                      value={draft.audience}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, audience: event.target.value })}
                    />
                  </Field>
                  <Field label="作品状态">
                    <Select
                      ariaLabel="作品状态"
                      value={draft.status}
                      options={BRIEF_STATUS_OPTIONS}
                      disabled={archived || saving}
                      onChange={(status) => setDraft({ ...draft, status })}
                    />
                  </Field>
                </div>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="作品名称" value={brief?.title ?? ""} />
                <SpbMetaRow label="作品类型" value={(brief?.genre ?? []).join(" / ")} />
                <SpbMetaRow label="目标读者" value={brief?.audience ?? ""} />
                <SpbMetaRow
                  label="作品状态"
                  value={brief ? STORY_BRIEF_STATUS_LABELS[brief.status] : ""}
                />
              </dl>
            )}
          </section>

          <section className="novel-spb-card" aria-label="核心定位">
            <header className="novel-spb-card-head">
              <Target size={15} />
              <div className="novel-spb-card-heading">
                <h3>核心定位</h3>
                <p className="novel-meta">这个故事讲什么、怎么写；全部选填，可先留空再补充。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <div className="novel-spb-row">
                  <Field label="故事主题" htmlFor="story-theme" hint="选填，最多 1000 字">
                    <input
                      id="story-theme"
                      className="novel-input"
                      value={draft.theme}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, theme: event.target.value })}
                    />
                  </Field>
                  <Field label="基调 / 风格" htmlFor="story-tone" hint="选填，最多 200 字">
                    <input
                      id="story-tone"
                      className="novel-input"
                      value={draft.tone}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, tone: event.target.value })}
                    />
                  </Field>
                </div>
                <div className="novel-spb-row">
                  <Field label="叙事视角" htmlFor="story-pov" hint="选填，最多 200 字">
                    <input
                      id="story-pov"
                      className="novel-input"
                      value={draft.povStrategy}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, povStrategy: event.target.value })}
                    />
                  </Field>
                  <Field label="叙事时态" htmlFor="story-tense" hint="选填，最多 200 字">
                    <input
                      id="story-tense"
                      className="novel-input"
                      value={draft.tense}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, tense: event.target.value })}
                    />
                  </Field>
                </div>
                <Field
                  label="核心卖点"
                  htmlFor="story-premise"
                  hint="选填，最多 1000 字：主角、目标、冲突与代价"
                >
                  <textarea
                    id="story-premise"
                    className="novel-textarea"
                    value={draft.premise}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, premise: event.target.value })}
                  />
                </Field>
                <Field
                  label="一句话故事（Logline）"
                  htmlFor="story-logline"
                  hint="选填，最多 1000 字"
                >
                  <input
                    id="story-logline"
                    className="novel-input"
                    value={draft.logline}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, logline: event.target.value })}
                  />
                  <span className="novel-spb-counter">{draft.logline.length} 字</span>
                </Field>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="核心卖点" value={brief?.premise ?? ""} />
                <SpbMetaRow label="一句话故事" value={brief?.logline ?? ""} />
                <SpbMetaRow label="故事主题" value={brief?.theme ?? ""} />
                <SpbMetaRow label="基调 / 风格" value={brief?.tone ?? ""} />
                <SpbMetaRow label="叙事视角" value={brief?.povStrategy ?? ""} />
                <SpbMetaRow label="叙事时态" value={brief?.tense ?? ""} />
              </dl>
            )}
          </section>

          <section className="novel-spb-card" aria-label="故事梗概">
            <header className="novel-spb-card-head">
              <BookOpenText size={15} />
              <div className="novel-spb-card-heading">
                <h3>故事梗概</h3>
                <p className="novel-meta">选填；摘要是计划用文本，不写进章节正文。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <Field label="故事梗概（简要）" htmlFor="story-synopsis" hint="最多 100000 字">
                  <textarea
                    id="story-synopsis"
                    className="novel-textarea"
                    value={draft.synopsis}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, synopsis: event.target.value })}
                  />
                  <span className="novel-spb-counter">{draft.synopsis.length} 字</span>
                </Field>
              </div>
            ) : (
              <div className="novel-spb-card-body">
                <p className={`novel-spb-readonly${(brief?.synopsis ?? "").trim() ? "" : " is-empty"}`}>
                  {(brief?.synopsis ?? "").trim() || "未填写"}
                </p>
                <span className="novel-spb-counter">{(brief?.synopsis ?? "").length} 字</span>
              </div>
            )}
          </section>

          <section className="novel-spb-card" aria-label="计划与约束">
            <header className="novel-spb-card-head">
              <CalendarClock size={15} />
              <div className="novel-spb-card-heading">
                <h3>计划与约束</h3>
                <p className="novel-meta">时间计划与创作红线；与项目目标字数分开保存。</p>
              </div>
            </header>
            {editing ? (
              <div className="novel-spb-card-body">
                <Field label="计划完成日期" htmlFor="story-deadline" hint="选填，YYYY-MM-DD">
                  <input
                    id="story-deadline"
                    type="date"
                    className="novel-input"
                    value={draft.plannedDeadline ?? ""}
                    disabled={archived || saving}
                    onChange={(event) =>
                      setDraft({ ...draft, plannedDeadline: event.target.value || null })
                    }
                  />
                  {errors.plannedDeadline && (
                    <span className="novel-field-error">{errors.plannedDeadline}</span>
                  )}
                </Field>
                <Field label="创作约束" hint="最多 50 项，例如「不写穿越」「每章不超过 3000 字」">
                  <TagEditor
                    tags={draft.constraints}
                    disabled={archived || saving}
                    placeholder="用逗号分隔"
                    onChange={(constraints) => setDraft({ ...draft, constraints })}
                  />
                </Field>
              </div>
            ) : (
              <dl className="novel-spb-meta-list">
                <SpbMetaRow label="计划完成日期" value={brief?.plannedDeadline ?? ""} />
                <SpbMetaRow label="创作约束" value={(brief?.constraints ?? []).join(" / ")} />
              </dl>
            )}
          </section>
        </div>

        <aside className="novel-spb-aside" aria-label="填写帮助">
          <section className="novel-spb-card" aria-label="当前定位概览">
            <header className="novel-spb-card-head">
              <Target size={15} />
              <div className="novel-spb-card-heading">
                <h3>当前定位概览</h3>
                <p className="novel-meta">随草稿实时更新；空字段显示「未填写」。</p>
              </div>
            </header>
            <dl className="novel-spb-meta-list">
              <SpbMetaRow label="核心卖点" value={draft.premise} />
              <SpbMetaRow label="一句话故事" value={draft.logline} />
              <SpbMetaRow label="故事主题" value={draft.theme} />
            </dl>
          </section>

          <section className="novel-spb-card" aria-label="字段说明">
            <header className="novel-spb-card-head">
              <Info size={15} />
              <div className="novel-spb-card-heading">
                <h3>字段说明</h3>
                <p className="novel-meta">只解释本页字段用途与校验上限，不自动推荐内容。</p>
              </div>
            </header>
            <dl className="novel-spb-help">
              {BRIEF_HELP.map((item) => (
                <div key={item.label} className="novel-spb-help-row">
                  <dt>{item.label}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          </section>
        </aside>
      </div>

      <div className="novel-form-actions novel-spb-footer">
        {editing ? (
          <>
            <button
              type="button"
              className="novel-btn"
              disabled={archived || saving || conflict || missingVersion}
              onClick={() => void save()}
            >
              {saving ? "保存中…" : "保存企划"}
            </button>
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={saving}
              onClick={discardEdits}
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="novel-btn"
            disabled={archived || missingVersion}
            data-tip={archived ? "项目已归档，恢复为进行中后才能修改" : undefined}
            onClick={beginEdit}
          >
            <PenLine size={14} /> 编辑企划
          </button>
        )}
        <span
          className="novel-spb-save-state"
          data-state={editing ? (dirty ? "dirty" : "clean") : "saved"}
          role="status"
        >
          {editing
            ? dirty
              ? "有未保存修改"
              : "当前内容与已保存版本一致"
            : brief
              ? `已保存 · 上次保存：${brief.updatedAt.replace("T", " ").slice(0, 19)}`
              : "尚未创建企划"}
        </span>
      </div>
    </div>
  );
}
