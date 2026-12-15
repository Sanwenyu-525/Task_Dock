import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Dialog, type SelectOption } from "../../../components/ui";
import { Field } from "./shared";
import { NovelChapterPicker } from "./NovelChapterPicker";
import { NovelAdjacentStepper } from "./NovelAdjacentStepper";
import type { useSceneEditor } from "./useSceneEditor";
import type { useSceneData } from "./useSceneData";
import type { useScenePlanningNavigation } from "./useScenePlanningNavigation";
import type { NovelScenePlan } from "./timelineScene";

type Editor = ReturnType<typeof useSceneEditor>;
type SceneDirectory = Pick<ReturnType<typeof useSceneData>, "coreLoading" | "coreError" | "auxLoading" | "auxErrors" | "sceneRevision" | "reload">;

type LocationProps = {
  editor: Editor;
  data: SceneDirectory;
  navigation: ReturnType<typeof useScenePlanningNavigation>;
  chapterOptions: SelectOption[];
  prevScene: NovelScenePlan | null;
  nextScene: NovelScenePlan | null;
  onMoved: () => void;
};

export function SceneDetailLocation({ editor, data, navigation, chapterOptions, prevScene, nextScene, onMoved }: LocationProps) {
  const source = chapterOptions.find(item => item.value === editor.chapterId);
  const directoryError = data.coreError || data.auxErrors.chapters || data.auxErrors.volumes;
  const loading = data.coreLoading || data.auxLoading;
  const moveHint = editor.blocked ? undefined : editor.dirty ? "请先保存当前场景的修改，再移动章节。"
    : !loading && !directoryError && chapterOptions.length < 2 ? "创建另一个章节后即可移动场景。" : undefined;
  const canOpen = !editor.blocked && !moveHint && !directoryError && !loading && !!source;

  return <>
    <div className="novel-scb-crumb">
      <div className="novel-scb-crumb-path">
        <span>{source?.label ?? "未选择章节"}</span>
        <ChevronRight size={13} />
        <strong>{editor.draft.title.trim() || "未命名场景"}</strong>
      </div>
      <div className="novel-scb-crumb-nav">
        {!editor.creating && navigation.openChapter && <button type="button" className="novel-btn"
          disabled={navigation.blocked || data.coreLoading || Boolean(data.coreError)} onClick={navigation.openChapter}
          data-tip={navigation.blocked ? "请先保存或放弃场景草稿" : undefined}>打开本章正文</button>}
        {editor.selected && !editor.creating && <button type="button" className="novel-btn novel-btn-ghost"
          disabled={!canOpen} onClick={editor.openChapterMove} data-tip={moveHint}>移动到其他章节</button>}
        <NovelAdjacentStepper
          previous={prevScene} next={nextScene} label="场景切换"
          previousLabel="上一个场景" nextLabel="下一个场景"
          firstHint="已经是本章第一个场景" lastHint="已经是本章最后一个场景"
          showLabels
          onSelect={(id) => {
            const item = id === prevScene?.id ? prevScene : id === nextScene?.id ? nextScene : null;
            if (item) editor.selectScene(item);
          }}
        />
      </div>
    </div>
    {editor.selected && !editor.creating && moveHint && <p className="novel-muted">{moveHint}</p>}
    {editor.movingChapter && source && editor.selected && <SceneMoveDialog editor={editor} source={source}
      chapterOptions={chapterOptions} data={data} loading={loading} directoryError={directoryError} onMoved={onMoved} />}
  </>;
}

function SceneMoveDialog({ editor, source, chapterOptions, data, loading, directoryError, onMoved }: {
  editor: Editor;
  source: SelectOption;
  chapterOptions: SelectOption[];
  data: SceneDirectory;
  loading: boolean;
  directoryError: string | null;
  onMoved: () => void;
}) {
  const [choice, setChoice] = useState<{ id: string; revision?: number } | null>(null);
  const options = chapterOptions.filter(chapter => chapter.value !== source.value);
  const destination = options.find(option => option.value === choice?.id);
  const changed = choice !== null && choice.revision !== data.sceneRevision;
  const expected = choice?.revision;
  const canMove = destination && expected !== undefined && !changed && !loading
    && !directoryError && !editor.blocked && !editor.dirty;

  return <Dialog open title="移动场景" size="md" onClose={editor.closeChapterMove} dismissOnScrim={!editor.saving}
    footer={<>
      <button type="button" className="novel-btn" disabled={!canMove}
        onClick={() => { if (canMove) void editor.moveToChapter(destination, expected, onMoved); }}>
        {editor.saving ? "正在移动…" : "确认移动"}
      </button>
      <button type="button" className="novel-btn-ghost" disabled={editor.saving} onClick={editor.closeChapterMove}>取消</button>
    </>}>
    <div className="novel-form" style={{ overflowWrap: "anywhere" }} aria-busy={editor.saving || loading}>
      <p>场景「{editor.selected?.title}」目前在「{source.label}」。</p>
      <Field label="目标章节">
        <NovelChapterPicker ariaLabel="目标章节" value={destination?.value ?? ""} options={options}
          placeholder="选择目标卷章" disabled={editor.saving || loading || Boolean(directoryError)}
          onChange={id => setChoice({ id, revision: data.sceneRevision })} />
      </Field>
      {destination && <p>移动后的位置：{destination.label} · 章内最后一个场景</p>}
      <p>正文留在原章。场景关联继续保留，叙事呈现、人物弧光节点和关系阶段随场景换章。</p>
      <p>线索状态历史保留原位置。审校与连续性检查保留原范围，范围失配时需重新绑定或检查。</p>
      {(editor.saveError || directoryError) && <div role="alert" className="novel-field-error">
        <p>{editor.saveError || directoryError}</p>
        <button type="button" className="novel-btn-ghost" disabled={loading || editor.saving}
          onClick={() => void data.reload()}>重新读取移动信息</button>
      </div>}
      {changed && !loading && !directoryError && <div role="status">
        <p>场景或关联已更新，请核对最新的场景和目标章节。</p>
        {destination && <button type="button" className="novel-btn-ghost" disabled={editor.blocked}
          onClick={() => setChoice({ id: destination.value, revision: data.sceneRevision })}>已核对最新位置</button>}
      </div>}
      {choice && !destination && <p role="status">原先选择的目标已不可用，请重新选择章节。</p>}
    </div>
  </Dialog>;
}
