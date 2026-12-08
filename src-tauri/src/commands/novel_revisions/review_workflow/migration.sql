-- 老的手动状态历史保持 NULL；类型化修订动作仍只占一条原问题历史。
ALTER TABLE novel_review_issue_history ADD COLUMN workflow_kind TEXT
  CHECK (workflow_kind IS NULL OR workflow_kind IN ('revision_started','manual_review_passed','manual_review_failed','reopened'));
ALTER TABLE novel_review_issue_history ADD COLUMN workflow_context_json TEXT
  CHECK ((workflow_kind IS NULL AND workflow_context_json IS NULL)
    OR (workflow_kind IS NOT NULL AND workflow_context_json IS NOT NULL
      AND json_valid(workflow_context_json)
      AND json_type(workflow_context_json,'$.version') IS 'integer'
      AND json_extract(workflow_context_json,'$.version')=1
      AND json_type(workflow_context_json,'$.cycleNo') IS 'integer'
      AND json_extract(workflow_context_json,'$.cycleNo')>=1
      AND json_type(workflow_context_json,'$.requestActor') IS 'text'
      AND length(trim(json_extract(workflow_context_json,'$.requestActor'))) BETWEEN 1 AND 240
      AND json_type(workflow_context_json,'$.requestId') IS 'text'
      AND length(trim(json_extract(workflow_context_json,'$.requestId'))) BETWEEN 1 AND 200
      AND json_type(workflow_context_json,'$.actorKind') IS 'text'
      AND json_extract(workflow_context_json,'$.actorKind') IN ('human','agent','system')
      AND json_type(workflow_context_json,'$.actorLabel') IS 'text'
      AND length(trim(json_extract(workflow_context_json,'$.actorLabel')))>=1
      AND json_type(workflow_context_json,'$.issueRevisionAfter') IS 'integer'
      AND json_extract(workflow_context_json,'$.issueRevisionAfter')>=0
      AND json_type(workflow_context_json,'$.requestFingerprint') IS 'text'
      AND length(json_extract(workflow_context_json,'$.requestFingerprint'))=64));
CREATE UNIQUE INDEX uq_novel_review_workflow_request ON novel_review_issue_history
  (project_id,json_extract(workflow_context_json,'$.requestActor'),json_extract(workflow_context_json,'$.requestId'))
  WHERE workflow_kind IS NOT NULL;
CREATE UNIQUE INDEX uq_novel_review_workflow_cycle_start ON novel_review_issue_history
  (project_id,issue_id,json_extract(workflow_context_json,'$.cycleNo'))
  WHERE workflow_kind='revision_started';
CREATE TRIGGER novel_review_workflow_history_immutable BEFORE UPDATE ON novel_review_issue_history
WHEN OLD.workflow_kind IS NOT NULL OR NEW.workflow_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT,'修订复核历史不可修改'); END;
