-- Keep executed cases and their immutable history when a single case is deleted.
-- A project cascade has already removed its parent row. Backup replacement removes runs first.
CREATE TRIGGER game_test_cases_preserve_run_history
BEFORE DELETE ON game_test_cases
WHEN EXISTS (SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS (SELECT 1 FROM game_test_runs WHERE project_id=OLD.project_id AND case_id=OLD.id)
BEGIN
    SELECT RAISE(ABORT,'test cases with execution history cannot be physically deleted');
END;
