//! CLI 公开命令帮助与发现契约；不执行命令。
pub const USAGE: &str = r#"Task Dock Agent CLI

用法:
  领域写命令的 --payload JSON 可替换为 --payload-file PATH（UTF-8 JSON，二选一，大小上限不变）。
  taskdock status [--json]
  taskdock info [--json]
  taskdock project list [--json] [--limit N] [--offset N] [--kind 项目类型]
  taskdock project get <project_id|plan_id>
  taskdock project current
  taskdock project item list --project-id ID [--parent-id ID] [--stage S] [--status S]
  taskdock project item get --project-id ID --item-id ID
  taskdock project item save --project-id ID --payload JSON [--request-id ID]
  taskdock project item delete-impact --project-id ID --item-id ID
  taskdock project item delete --project-id ID --payload JSON [--request-id ID]
  taskdock project create --name ... [--kind general] [--goal ...] [--template ID]
                          [--root <绝对目录>] [--dir-mode metadata_only|attach_existing|create_new]
                          [--request-id ID]
  taskdock project update <project_id|plan_id> --base-revision N
                          [--name ...] [--description ...] [--goal ...]
                          [--status active|archived] [--target-date YYYY-MM-DD]
  taskdock task list [--project ID] [--status pending|completed|all] [--search KW] [--limit N]
  taskdock task get <task_id>
  taskdock task create --title <标题> [--project ID] [--description ...] [--priority 0-3] [--due ISO] [--tag x]
  taskdock task update <task_id> --base-revision N [--title ...] [--description ...]
  taskdock task complete <task_id> [--base-revision N]
  taskdock task link <task_id> --project ID
  taskdock task unlink <task_id> --project ID
  taskdock task search <关键词>
  taskdock plan list [--project ID] [--limit N]
  taskdock plan current
  taskdock plan get <plan_id>
  taskdock knowledge bases
  taskdock knowledge search <关键词> [--kb ID] [--limit N]
  taskdock knowledge get <document_id>
  taskdock knowledge create --title ... (--content ... | --file path) [--kb-id ID | --kb-name NAME]
  taskdock knowledge update <document_id> [--title ...] [--content ...] --base-revision N
  taskdock decision list [--project ID] [--status ...]
  taskdock decision get <decision_id>
  taskdock decision create --title ... --decision ... [--context ...] [--project ID] [--status accepted]
  taskdock context get [--project ID] [--task-id ID] [--task 描述] [--budget N] [--format markdown|json|compact_json]
  taskdock context search <关键词>
  taskdock context export [--project ID] [--format markdown|json|compact_json]
  taskdock agent registry
  taskdock agent activity [--agent ID] [--interface cli|mcp|rest|file] [--limit N]
  taskdock agent handoff list [--status pending] [--project ID]
  taskdock agent handoff get <handoff_id>
  taskdock agent handoff evidence <handoff_id>   # 仅指定 Agent 本人（有效 token 与当前授权）读取批注修改证据
  taskdock agent handoff proposal-submit <handoff_id> --operation-id <uuid> --stdin [--json]   # 私有建议 JSON 经 stdin；不写正文
  taskdock agent handoff create --to <agent_id> --summary ... [--project ID] [--task-id ID]
  taskdock agent handoff accept <handoff_id> --base-revision N
  taskdock agent handoff reject <handoff_id> --base-revision N --reason ...
  taskdock agent handoff complete <handoff_id> --base-revision N
  taskdock agent report create --summary ... [--result completed|partial|blocked|failed] [--handoff ID]
  taskdock agent report list [--agent ID] [--handoff ID]
  taskdock search <关键词> [--kind task|knowledge|decision|project]
  taskdock sync status
  taskdock sync init [--path <绝对目录>] [--name <名称>]
  taskdock sync export
  taskdock sync scan
  taskdock sync conflicts
  taskdock sync resolve <conflict_id> --resolution db|file|dismiss
  taskdock domain manifest --project-id ID
  taskdock domain ops
  taskdock novel volume list|get|save|delete-impact|delete --project-id ID [--volume-id ID] [--payload JSON]
  taskdock novel chapter list|get|save|delete-impact|delete|content|update-content --project-id ID [--chapter-id ID] [--payload JSON] [--content ... | --file path] [--expected-revision N]
  taskdock novel rules get|list --project-id ID --json
  创作规范：读取项目已保存的完整规则快照及 effectiveMarkdown（仅启用项）；AI 写作、审校或批注修改前先读取当前项目规范。
  taskdock novel rules save --project-id ID (--payload JSON | --payload-file PATH) --request-id ID --json
  规范保存需 projects.write 与当前小说项目；载荷 {expectedRevision,expectedVersionToken,rules:[{id,category,title,body,enabled,sortOrder}]}，提交完整规则文档，保留无关规则，不传来源字段。版本冲突重新读取，禁止自动覆盖。
  taskdock novel chapter annotations --project-id ID --chapter-id ID [--limit N --offset N]
  批注读取：仅当前授权项目的有效章节、不返回删除记录；每页最多 50 条，含实际批注原文、意见、版本及证据质量。仅 recordKind=annotation 且 verified_current 附带当前有效 evidence.packageId；摘录仅供参考，其他状态需人工核对。读取不修改正文。
  taskdock novel chapter goal-save --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  本章目标载荷：{id,targetWords,expectedRevision}；targetWords 为 1..50000000，0 清除；expectedRevision 取章节摘要的 goalRevision，独立于正文 revision。响应为章节摘要，targetWords=null 表示未设置。
  taskdock novel chapter research-save --project-id ID [--chapter-id ID] (--payload JSON | --payload-file PATH) [--request-id ID]
  taskdock novel chapter research-list --project-id ID [--chapter-id ID] [--limit N --offset N]
  taskdock novel chapter research-note --project-id ID --record-id ID
  正文调研载荷：{chapterId,expectedContentSha256,source:{linkId,noteId,noteRevision,sourceExcerpts,appliedText},anchor:null|{start,end,text}}；最多 1 MiB，不修改正文。
  chapter content 响应含 contentSha256（原样存储正文 UTF-8 的 SHA256）；可选锚点按 LF 换行正文的 UTF16 半开区间计数，保存时同时校验 SHA 和选区原文。
  来源选择复用 novel brief source-notes/source-note；research-list 先按原笔记权限过滤再分页，research-note 回读当前有效原笔记。
  taskdock novel character list|get|save --project-id ID [--character-id ID] [--query KW] [--faction-entry-id ID] [--payload JSON]
  taskdock novel character save-with-adoptions --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  taskdock novel character adoptions --project-id ID [--character-id ID] [--limit N --offset N]
  taskdock novel character adoption-note --project-id ID --adoption-id ID
  人物采纳载荷：{id?,expectedRevision,draft:{name,aliases,intro,appearance,background,motivation,faction,status,notes,tags},adoptions:[{linkId,noteId,noteRevision,field,sourceExcerpts?,appliedText}]}。
  人物创建 expectedRevision=0；更新携带当前 revision。完整字段保存，field 仅接受 intro/appearance/background/motivation/faction/notes，载荷最多 4 MiB。
  来源使用 novel brief source-notes/source-note；历史按原笔记读取权限过滤，adoption-note 回读当前有效原笔记。
  taskdock novel worldview list|get|save --project-id ID [--worldview-id ID] [--kind KIND] [--query KW] [--payload JSON]
  taskdock novel research save --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  taskdock novel research list --project-id ID [--target-kind worldview|timeline_event|scene] [--target-id ID] [--limit N --offset N]
  taskdock novel research note --project-id ID --record-id ID
  对象调研载荷：{targetKind:"worldview"|"timeline_event"|"scene",targetId,source:{linkId,noteId,noteRevision,sourceExcerpts,appliedText}}；最多 1 MiB，只追加来源记录，不修改目标字段或正文。
  整书列表省略目标筛选；单对象同时提供 --target-kind 与 --target-id。来源复用 novel brief source-notes/source-note，历史先按原笔记读取权限过滤再分页。
  taskdock novel writing-activity get --project-id ID [--month YYYY-MM]
  taskdock novel writing-activity settings-save --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  taskdock novel writing-activity clear-preview --project-id ID [--date YYYY-MM-DD]
  taskdock novel writing-activity clear --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  写作设置载荷：{enabled,timezone}；清除载荷：{date?,previewHash,confirm:true}。省略 date 才表示全书。
  taskdock novel ref list --project-id ID [--entity-type TYPE] [--entity-id ID]
  taskdock novel relation list|get|save|delete-impact|delete --project-id ID [--character-id ID] [--relation-id ID] [--payload JSON]
  taskdock novel timeline-event get --project-id ID --event-id ID
  taskdock novel timeline-event save --project-id ID --payload JSON
  taskdock novel timeline-event delete-impact --project-id ID --event-id ID
  taskdock novel timeline-event delete --project-id ID --payload JSON
  taskdock novel timeline-event links-set --project-id ID --payload JSON
  taskdock novel timeline-relation get --project-id ID --relation-id ID
  taskdock novel timeline-relation save --project-id ID --payload JSON
  taskdock novel timeline-relation delete-impact --project-id ID --relation-id ID
  taskdock novel timeline-relation delete --project-id ID --payload JSON
  taskdock novel event-presentation get --project-id ID --presentation-id ID
  taskdock novel event-presentation save --project-id ID --payload JSON
  taskdock novel event-presentation delete-impact --project-id ID --presentation-id ID
  taskdock novel event-presentation delete --project-id ID --payload JSON
  taskdock novel outline get --project-id ID --node-id ID
  taskdock novel outline save --project-id ID --payload JSON
  taskdock novel outline move --project-id ID --payload JSON
  taskdock novel outline reorder --project-id ID --payload JSON
  taskdock novel outline plotlines-set --project-id ID --payload JSON
  taskdock novel outline delete-impact --project-id ID --node-id ID
  taskdock novel outline delete --project-id ID --payload JSON
  taskdock novel plotline get --project-id ID --plotline-id ID
  taskdock novel plotline save --project-id ID --payload JSON
  taskdock novel plotline reorder --project-id ID --payload JSON
  taskdock novel plotline delete-impact --project-id ID --plotline-id ID
  taskdock novel plotline delete --project-id ID --payload JSON
  taskdock novel brief get --project-id ID
  taskdock novel brief save --project-id ID --payload JSON
  taskdock novel brief source-notes|adoptions --project-id ID [--limit N --offset N]
  taskdock novel brief source-note --project-id ID --link-id ID
  taskdock novel brief save-with-adoptions --project-id ID (--payload JSON | --payload-file PATH) [--request-id ID]
  taskdock novel brief adoption-note --project-id ID --adoption-id ID
  taskdock novel planning snapshot --project-id ID
  taskdock novel arc snapshot --project-id ID
  taskdock novel arc get --project-id ID --arc-id ID
  taskdock novel arc save --project-id ID --payload JSON
  taskdock novel arc delete-impact --project-id ID --arc-id ID
  taskdock novel arc delete --project-id ID --payload JSON
  taskdock novel arc-node get --project-id ID --node-id ID
  taskdock novel arc-node save --project-id ID --payload JSON
  taskdock novel arc-node delete-impact --project-id ID --node-id ID
  taskdock novel arc-node delete --project-id ID --payload JSON
  taskdock novel relation-stage get --project-id ID --stage-id ID
  taskdock novel relation-stage save --project-id ID --payload JSON
  taskdock novel relation-stage delete-impact --project-id ID --stage-id ID
  taskdock novel relation-stage delete --project-id ID --payload JSON
  taskdock novel thread get --project-id ID --thread-id ID
  taskdock novel thread save --project-id ID --payload JSON
  taskdock novel thread links-set --project-id ID --payload JSON
  taskdock novel thread delete-impact --project-id ID --thread-id ID
  taskdock novel thread delete --project-id ID --payload JSON
  taskdock novel review-round get --project-id ID --round-id ID
  taskdock novel review-round save --project-id ID --payload JSON
  taskdock novel review-round delete-impact --project-id ID --round-id ID
  taskdock novel review-round delete --project-id ID --payload JSON
  taskdock novel review-issue get --project-id ID --issue-id ID
  taskdock novel review-issue workflow --project-id ID --issue-id ID
  taskdock novel review-issue save --project-id ID --payload JSON
  taskdock novel review-issue delete-impact --project-id ID --issue-id ID
  taskdock novel review-issue delete --project-id ID --payload JSON
  taskdock novel revision list --project-id ID --chapter-id ID [--limit N] [--offset N]
  taskdock novel export create --project-id ID --payload '{"confirm":true}' [--request-id ID]
  taskdock novel export list --project-id ID [--limit N] [--offset N]
  taskdock novel export get --project-id ID --export-id ID
  taskdock novel revision get --project-id ID --revision-id ID
  taskdock novel revision create --project-id ID --payload JSON
  taskdock novel revision diff --project-id ID --chapter-id ID --from-revision-id ID [--to-revision-id ID]
  taskdock novel revision restore-impact --project-id ID --revision-id ID
  taskdock novel revision restore --project-id ID --payload JSON
  taskdock novel revision delete-impact --project-id ID --revision-id ID
  taskdock novel revision delete --project-id ID --payload JSON
  taskdock novel thread snapshot --project-id ID [--chapter-id ID | --link-id ID]
  taskdock novel timeline snapshot --project-id ID [--character-id ID [--limit 1-200] [--offset N]]
  taskdock novel character delete-impact --project-id ID --character-id ID
  taskdock novel worldview delete-impact --project-id ID --entry-id ID
  taskdock novel character|worldview delete --project-id ID --payload JSON
  taskdock novel chapter recent --project-id ID [--limit 1-100]
  taskdock novel planning summary --project-id ID
  taskdock novel timeline recent --project-id ID [--limit 1-50]
  taskdock novel ref snapshot --project-id ID --chapter-id ID
  taskdock novel ref get|delete-impact --project-id ID --ref-id ID
  taskdock novel ref add|update|delete|reorder --project-id ID --payload JSON
  taskdock novel scene snapshot --project-id ID
  taskdock novel scene get|delete-impact --project-id ID --scene-id ID
  taskdock novel scene save|links-set|reorder|delete --project-id ID --payload JSON
  taskdock novel continuity snapshot --project-id ID
  taskdock novel continuity run --project-id ID --payload JSON
  taskdock novel continuity ai-import --project-id ID --payload JSON
  taskdock novel continuity-finding get --project-id ID --finding-id ID
  taskdock novel continuity-finding observations --project-id ID --finding-id ID [--limit N] [--offset N]
  taskdock novel continuity-finding observation --project-id ID --observation-id ID
  taskdock novel continuity-finding review-preview --project-id ID --finding-id ID --review-round-id ID
  taskdock novel continuity-finding review-convert --project-id ID (--payload JSON | --payload-file PATH) --request-id ID
  taskdock novel continuity-finding review-source --project-id ID (--issue-id ID | --finding-id ID)
  taskdock novel continuity-finding update --project-id ID --payload JSON
  taskdock novel continuity-finding delete-impact --project-id ID --finding-id ID
  taskdock novel continuity-finding delete --project-id ID --payload JSON
  taskdock novel review snapshot --project-id ID
  taskdock novel overview stats --project-id ID
  taskdock novel goal save --project-id ID --payload JSON
  taskdock novel source limits|root-list|scan-list|file-list|conflict-list --project-id ID [--payload JSON]
  taskdock novel source root-save|root-delete|scan-start|scan-status|scan-cancel|file-preview|import-preview|import-apply|conflict-resolve --project-id ID --payload JSON
  taskdock comic episode list|get --project-id ID [--episode-id ID]
  taskdock comic episode script --project-id ID --episode-id ID [--chunk-offset N] [--chunk-bytes N]
  taskdock comic episode update-script --project-id ID --episode-id ID (--content TEXT | --file PATH) --expected-revision N
  taskdock comic shot list|update --project-id ID [--episode-id ID] [--shot-id ID] [--description ...] [--character-ids ID,ID] [--scene-id ID] [--dialogue ...] [--shot-size ...] [--camera-move ...] [--duration-sec N] [--status todo|doing|blocked|done] [--note ...] [--expected-revision N]
  taskdock comic media list|get|update|adopt --project-id ID [--shot-id ID] [--media-id ID] [--version-label ...] [--status ...] [--review-note ...] [--expected-revision N]
  taskdock comic character list|get --project-id ID [--character-id ID]
  taskdock comic scene list|get --project-id ID [--scene-id ID]
  taskdock comic prompt list|get --project-id ID [--prompt-version-id ID]
  taskdock comic skill list|get --project-id ID [--skill-id ID] [--snapshot-id ID]
  taskdock comic generation list|create --project-id ID [--episode-id ID] [--shot-id ID] [--prompt-version-id ID] [--rendered-prompt TEXT | --rendered-prompt-file PATH]
  taskdock game test-case list --project-id ID --object-id ID
  taskdock game test-case save --project-id ID --payload JSON
  taskdock game test-run list --project-id ID --object-id ID
  taskdock game test-fact list --project-id ID
  taskdock game test-execution request --project-id ID --payload JSON
  taskdock game test-execution list --project-id ID [--object-id ID]
  taskdock game acceptance list --project-id ID --object-id ID
  taskdock game release-scope list --project-id ID
  taskdock game release-scope get --project-id ID --scope-id ID [--revision N]
  taskdock game facts get --project-id ID
  taskdock game facts confirm --project-id ID --payload JSON
  taskdock game asset list --project-id ID
  taskdock game asset save --project-id ID --payload JSON
  taskdock game build list|create --project-id ID [--payload JSON]
  taskdock game test list|create --project-id ID [--payload JSON]
  taskdock game handoff get --project-id ID --handoff-id ID
  taskdock game delivery create --project-id ID --payload JSON
  taskdock game lifecycle get --project-id ID
  taskdock game requirement list|get --project-id ID [--requirement-id ID]
  taskdock game requirement targets --project-id ID --kind design_version|workspace_item|test|release_receipt
  taskdock game requirement create|update|link|unlink --project-id ID (--payload JSON | --payload-file PATH)
  taskdock game lifecycle history --project-id ID [--before-revision N]
  taskdock game lifecycle record|review|iterate --project-id ID (--payload JSON | --payload-file PATH)
  taskdock game content list --project-id ID [--object-type TYPE] [--keyword TEXT]
  taskdock game content get --project-id ID --object-id ID
  taskdock game content save --project-id ID (--payload JSON | --payload-file PATH)
  taskdock game design list --project-id ID --object-id ID
  taskdock game design create|approve --project-id ID (--payload JSON | --payload-file PATH)
  游戏阶段评审、发布批准与设计版本批准需要本机用户身份。
  taskdock general stats get --project-id ID
  taskdock general milestone list|save --project-id ID [--payload JSON]
  taskdock general material list --project-id ID
  taskdock general material get --project-id ID --material-id ID
  taskdock general material save --project-id ID --payload JSON
  taskdock development summary get --project-id ID
  taskdock development git-snapshot get --project-id ID
  taskdock development task-evidence list --project-id ID --task-id ID
  taskdock development build-trace list --project-id ID --task-id ID
  taskdock development item list --project-id ID [--parent-id ID] [--stage S] [--status S]
  taskdock development item get --project-id ID --item-id ID
  taskdock development item save --project-id ID --payload JSON
  taskdock development task-link create --project-id ID --payload JSON

全局:
  --request-id ID 写操作幂等键（未指定时自动生成）
  --json     stdout 输出统一 JSON 信封
  --fields   a,b,c 只返回指定字段
"#;

/// CLI 命令注册表（真源）。帮助文本、文档契约测试与参数校验都从这里派生，
/// 避免「文档写一套、实现是另一套」。
pub const COMMANDS: &[(&str, &str, &str)] = &[
    ("status", "-", "接口/工作空间/数据库/版本总览"),
    ("info", "-", "版本、路径、协议、schema"),
    (
        "project",
        "list|get|current|create|update|item",
        "项目列表/详情/当前/创建/更新",
    ),
    (
        "task",
        "list|get|create|update|complete|search|link|unlink",
        "任务读写和项目关联",
    ),
    ("plan", "list|current|get", "规划列表/当前/详情"),
    (
        "knowledge",
        "bases|search|get|create|update",
        "知识检索与写入",
    ),
    ("decision", "list|get|create", "决策记录"),
    ("context", "get|search|export", "上下文装配与导出"),
    (
        "agent",
        "registry|activity|handoff|report",
        "Agent 身份、交接与报告",
    ),
    ("search", "-", "跨类型搜索"),
    (
        "sync",
        "status|init|export|scan|conflicts|resolve",
        "文件同步与冲突",
    ),
    ("domain", "manifest|ops", "项目领域 Manifest 与操作清单"),
    (
        "novel",
        "volume|chapter|character|worldview|ref|revision|review-round|review-issue|relation|arc-node|relation-stage|overview|goal|planning|brief|plotline|outline|arc|thread|timeline|timeline-event|timeline-relation|event-presentation|scene|continuity|continuity-finding|review|source|research|writing-activity|export",
        "小说领域：卷/章节/人物/世界观/引用/调研",
    ),
    (
        "comic",
        "episode|shot|media|character|scene|prompt|skill|generation",
        "漫剧领域：剧集/镜头/素材/角色/场景/提示词/Skill 快照/生成记录",
    ),
    (
        "game",
        "facts|asset|build|test|handoff|delivery|lifecycle|content|design|requirement|test-case|test-run|test-fact|test-execution|acceptance|release-scope",
        "游戏领域：玩家需求追踪、阶段、策划对象、设计版本、引擎事实、资源、构建、测试、交接与回执",
    ),
    (
        "general",
        "stats|milestone|material",
        "通用领域：统计、里程碑与资料",
    ),
    (
        "development",
        "summary|git-snapshot|task-evidence|task-link|build-trace|item",
        "开发领域：事项、Git 快照、任务与构建证据",
    ),
];

/// 供帮助输出与诊断使用的命令描述。
pub fn describe_cli_commands() -> Vec<String> {
    COMMANDS
        .iter()
        .map(|(group, sub, summary)| {
            if *sub == "-" {
                format!("taskdock {group} — {summary}")
            } else {
                format!("taskdock {group} {sub} — {summary}")
            }
        })
        .collect()
}

/// 文档契约：帮助文本必须覆盖注册表里的每个命令组与子命令。
/// 文档与实现漂移时（新增命令忘了写帮助）立刻失败。
pub fn check_cli_documentation_contract(usage: &str) -> Result<(), String> {
    let mut missing = Vec::new();
    for (group, sub, _) in COMMANDS {
        if !usage.contains(&format!("taskdock {group} "))
            && !usage.contains(&format!("taskdock {group}\n"))
        {
            missing.push(format!("taskdock {group}"));
        }
        if *sub == "-" {
            continue;
        }
        for one in sub.split('|') {
            if !usage.contains(&format!("taskdock {group} {one}")) {
                missing.push(format!("taskdock {group} {one}"));
            }
        }
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!("CLI 帮助缺少命令: {}", missing.join(", ")))
    }
}
