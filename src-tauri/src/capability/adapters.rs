//! v118 版本化 Agent Skill Adapter 注册表（代码即规则，禁止前端拼路径）。
//!
//! - 首批只登记已核实官方目录规则的 Agent；其余已接入 Agent 显式标注
//!   `detection_only` / `unsupported`，不凭经验编造固定路径。
//! - 安装检测（本地配置目录是否存在）与 Task Dock Agent 身份/授权严格分离：
//!   `registered` / `authorized` 只来自真实 `mcp_agents` 身份数据；目录被扫描到
//!   绝不等于 Agent 已加载（`agent_load_state` 默认 `unknown`，见扫描层）。
//! - 路径解析一律在后端完成；前端只传 Agent 筛选、项目选择与自定义根 ID。

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use crate::db::Db;
use crate::error::AppResult;

// ── 对外契约类型（字段逐字对齐 capability-workspace.ts）──────────────

/// Adapter 对单个来源根的静态规则描述（未扫描时的目录模板）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillAdapterRoot {
    pub source_root_id: String,
    pub scope: String,
    pub path_template: String,
    pub project_scoped: bool,
}

/// Adapter 对外清单条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillAdapterInfo {
    pub agent_id: String,
    pub display_name: String,
    pub adapter_version: String,
    /// `supported` | `detection_only` | `unsupported`。
    pub support: String,
    /// 本地安装/配置目录检测结果（与 Task Dock 授权无关）。
    pub installed: bool,
    /// 是否存在未撤销的 Task Dock Agent 身份登记。
    pub registered: bool,
    /// 已登记且授权范围非 disabled。
    pub authorized: bool,
    pub roots: Vec<SkillAdapterRoot>,
    pub supported_since: String,
    pub evidence_url: String,
    pub diagnostics: Vec<String>,
}

// ── 静态规则定义 ──────────────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
struct RootSpec {
    scope: &'static str,
    /// 展示用路径模板（含 `~` / `<project>` 占位）。
    template: &'static str,
    project_scoped: bool,
    /// 可选环境变量覆盖（如 `CODEX_HOME`）；未设置时走默认 home 拼接。
    env_var: Option<&'static str>,
    /// 解析后追加在 env/home 之后的相对子路径。
    suffix: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub struct AdapterSpec {
    agent_id: &'static str,
    display_name: &'static str,
    adapter_version: &'static str,
    /// `supported` | `detection_only` | `unsupported`。
    support: &'static str,
    /// 与 `mcp_agents.agent_id` 匹配时使用的别名（小写）。
    aliases: &'static [&'static str],
    user_roots: &'static [RootSpec],
    project_roots: &'static [RootSpec],
    supported_since: &'static str,
    evidence_url: &'static str,
    diagnostics: &'static [&'static str],
    /// 本地安装检测标记：任一目录存在即视为已安装（仅 supported 适配器填写）。
    install_markers: &'static [&'static str],
}

const USER: &str = "user";
const PROJECT: &str = "project";

/// 静态注册表。新增已核实目录规则的 Adapter 时追加版本条目，不改旧条目语义。
const SPECS: &[AdapterSpec] = &[
    AdapterSpec {
        agent_id: "claude-code",
        display_name: "Claude Code",
        adapter_version: "claude-code/v1",
        support: "supported",
        aliases: &["claude", "claude-code"],
        user_roots: &[RootSpec {
            scope: USER,
            template: "~/.claude/skills",
            project_scoped: false,
            env_var: None,
            suffix: ".claude/skills",
        }],
        project_roots: &[RootSpec {
            scope: PROJECT,
            template: "<project>/.claude/skills",
            project_scoped: true,
            env_var: None,
            suffix: ".claude/skills",
        }],
        supported_since: "2026-11-30",
        evidence_url: "https://code.claude.com/docs/en/skills",
        diagnostics: &[],
        install_markers: &[".claude"],
    },
    AdapterSpec {
        agent_id: "codex",
        display_name: "Codex",
        adapter_version: "codex/v1",
        support: "supported",
        aliases: &["codex", "openai-codex"],
        user_roots: &[
            RootSpec {
                scope: USER,
                template: "$CODEX_HOME/skills",
                project_scoped: false,
                env_var: Some("CODEX_HOME"),
                suffix: "skills",
            },
            RootSpec {
                scope: USER,
                template: "~/.codex/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".codex/skills",
            },
            RootSpec {
                scope: USER,
                template: "~/.agents/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".agents/skills",
            },
        ],
        project_roots: &[
            RootSpec {
                scope: PROJECT,
                template: "<project>/.agents/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".agents/skills",
            },
            RootSpec {
                scope: PROJECT,
                template: "<project>/.codex/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".codex/skills",
            },
        ],
        supported_since: "2026-11-30",
        evidence_url: "https://github.com/openai/codex",
        diagnostics: &["$CODEX_HOME 未设置时回退默认 ~/.codex；~/.agents/skills 为兼容旧位置。"],
        install_markers: &[".codex", ".agents"],
    },
    AdapterSpec {
        agent_id: "gemini-cli",
        display_name: "Gemini CLI",
        adapter_version: "gemini-cli/v1",
        support: "supported",
        aliases: &["gemini", "gemini-cli"],
        user_roots: &[
            RootSpec {
                scope: USER,
                template: "~/.gemini/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".gemini/skills",
            },
            RootSpec {
                scope: USER,
                template: "~/.agents/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".agents/skills",
            },
        ],
        project_roots: &[
            RootSpec {
                scope: PROJECT,
                template: "<project>/.gemini/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".gemini/skills",
            },
            RootSpec {
                scope: PROJECT,
                template: "<project>/.agents/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".agents/skills",
            },
        ],
        supported_since: "2026-11-30",
        evidence_url: "https://geminicli.com/docs/cli/skills",
        diagnostics: &[],
        install_markers: &[".gemini", ".agents"],
    },
    AdapterSpec {
        agent_id: "cursor",
        display_name: "Cursor",
        adapter_version: "cursor/v1",
        support: "supported",
        aliases: &["cursor", "cursor-agent"],
        user_roots: &[
            RootSpec {
                scope: USER,
                template: "~/.cursor/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".cursor/skills",
            },
            RootSpec {
                scope: USER,
                template: "~/.agents/skills",
                project_scoped: false,
                env_var: None,
                suffix: ".agents/skills",
            },
        ],
        project_roots: &[
            RootSpec {
                scope: PROJECT,
                template: "<project>/.cursor/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".cursor/skills",
            },
            RootSpec {
                scope: PROJECT,
                template: "<project>/.agents/skills",
                project_scoped: true,
                env_var: None,
                suffix: ".agents/skills",
            },
        ],
        supported_since: "2026-11-30",
        evidence_url: "https://cursor.com/docs/skills",
        diagnostics: &[],
        install_markers: &[".cursor", ".agents"],
    },
    // ── 已接入但目录规则未核实：只做身份检测，不写固定文件路径 ──
    AdapterSpec {
        agent_id: "trae",
        display_name: "Trae",
        adapter_version: "trae/detection-only",
        support: "detection_only",
        aliases: &["trae"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["官方 Skill 目录规则尚未核实；当前只能识别 Task Dock 内的 Agent 身份，不扫描文件系统目录。"],
        install_markers: &[],
    },
    AdapterSpec {
        agent_id: "qoder",
        display_name: "Qoder",
        adapter_version: "qoder/detection-only",
        support: "detection_only",
        aliases: &["qoder"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["官方 Skill 目录规则尚未核实；当前只能识别 Task Dock 内的 Agent 身份，不扫描文件系统目录。"],
        install_markers: &[],
    },
    AdapterSpec {
        agent_id: "opencode",
        display_name: "OpenCode",
        adapter_version: "opencode/detection-only",
        support: "detection_only",
        aliases: &["opencode", "open-code"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["官方 Skill 目录规则尚未核实；当前只能识别 Task Dock 内的 Agent 身份，不扫描文件系统目录。"],
        install_markers: &[],
    },
    AdapterSpec {
        agent_id: "dsh",
        display_name: "DSH",
        adapter_version: "dsh/unsupported",
        support: "unsupported",
        aliases: &["dsh"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["未核实到官方 Skill 目录约定；本轮不提供 Skill 发现能力。"],
        install_markers: &[],
    },
    AdapterSpec {
        agent_id: "zcode",
        display_name: "ZCode",
        adapter_version: "zcode/unsupported",
        support: "unsupported",
        aliases: &["zcode"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["未核实到官方 Skill 目录约定；本轮不提供 Skill 发现能力。"],
        install_markers: &[],
    },
    AdapterSpec {
        agent_id: "workbuddy",
        display_name: "WorkBuddy",
        adapter_version: "workbuddy/unsupported",
        support: "unsupported",
        aliases: &["workbuddy", "work-buddy"],
        user_roots: &[],
        project_roots: &[],
        supported_since: "",
        evidence_url: "",
        diagnostics: &["未核实到官方 Skill 目录约定；本轮不提供 Skill 发现能力。"],
        install_markers: &[],
    },
];

/// 按 agentId 查静态规则（含别名归一）。
pub fn find_spec(agent_id: &str) -> Option<&'static AdapterSpec> {
    let needle = agent_id.trim().to_ascii_lowercase();
    SPECS.iter().find(|s| {
        s.agent_id == agent_id
            || s.agent_id.to_ascii_lowercase() == needle
            || s.aliases.iter().any(|a| *a == needle)
    })
}

/// 当前用户主目录（Windows 优先 `USERPROFILE`，回退 `HOME`）。
pub fn home_dir() -> Option<PathBuf> {
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let p = PathBuf::from(profile);
        if p.as_os_str().len() > 0 {
            return Some(p);
        }
    }
    std::env::var_os("HOME").map(PathBuf::from)
}

/// 解析单条用户级根规则的绝对路径。
fn resolve_user_root(spec: &RootSpec) -> Option<PathBuf> {
    if let Some(env_var) = spec.env_var {
        if let Some(val) = std::env::var_os(env_var) {
            let v = PathBuf::from(val);
            if v.as_os_str().len() > 0 {
                return Some(v.join(spec.suffix));
            }
        }
    }
    Some(home_dir()?.join(spec.suffix))
}

/// 解析单条项目级根规则的绝对路径。
fn resolve_project_root(project_root: &Path, spec: &RootSpec) -> PathBuf {
    project_root.join(spec.suffix)
}

/// 扫描层使用的已解析根。
#[derive(Debug, Clone)]
pub struct ResolvedRoot {
    pub source_root_id: String,
    pub agent_id: String,
    pub scope: String,
    pub project_id: Option<String>,
    pub path: PathBuf,
    pub project_scoped: bool,
}

fn root_id(spec: &AdapterSpec, root: &RootSpec, project_id: Option<&str>) -> String {
    match (root.project_scoped, project_id) {
        (true, Some(pid)) => format!("{}:project:{}:{}", spec.agent_id, pid, root.template),
        _ => format!("{}:{}:{}", spec.agent_id, root.scope, root.template),
    }
}

/// 枚举 Adapter 的用户级根（受 include_user_roots 门控）。
pub fn resolve_user_roots(spec: &AdapterSpec) -> Vec<ResolvedRoot> {
    spec.user_roots
        .iter()
        .filter_map(|root| {
            let path = resolve_user_root(root)?;
            Some(ResolvedRoot {
                source_root_id: root_id(spec, root, None),
                agent_id: spec.agent_id.to_string(),
                scope: root.scope.to_string(),
                project_id: None,
                path,
                project_scoped: false,
            })
        })
        .collect()
}

/// 枚举 Adapter 在某个项目根下的项目级根。
pub fn resolve_project_roots(
    spec: &AdapterSpec,
    project_id: &str,
    project_root: &Path,
) -> Vec<ResolvedRoot> {
    spec.project_roots
        .iter()
        .map(|root| ResolvedRoot {
            source_root_id: root_id(spec, root, Some(project_id)),
            agent_id: spec.agent_id.to_string(),
            scope: root.scope.to_string(),
            project_id: Some(project_id.to_string()),
            path: resolve_project_root(project_root, root),
            project_scoped: true,
        })
        .collect()
}

// ── 身份 / 授权 / 安装检测 ─────────────────────────────────────────

struct AgentIdentity {
    registered: bool,
    authorized: bool,
}

/// 从真实 `mcp_agents` 表读取身份：未撤销行存在即 registered；
/// `scope` 为 `readonly` / `project_rw` 即已授权；`disabled` 或无行均为 false。
fn identity_for(conn: &Connection, spec: &AdapterSpec) -> AppResult<AgentIdentity> {
    let mut stmt = conn.prepare(
        "SELECT agent_id, scope, revoked_at FROM mcp_agents WHERE revoked_at IS NULL",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut registered = false;
    let mut authorized = false;
    for row in rows {
        let (agent_id, scope) = row?;
        let matches = spec.agent_id == agent_id || spec.aliases.iter().any(|a| *a == agent_id);
        if matches {
            registered = true;
            if matches!(scope.as_str(), "readonly" | "project_rw") {
                authorized = true;
            }
        }
    }
    Ok(AgentIdentity {
        registered,
        authorized,
    })
}

/// 本地安装检测：supported 适配器检查配置标记目录是否存在；
/// detection_only / unsupported 不编造路径，恒为 false。
fn detect_installed(spec: &AdapterSpec) -> bool {
    let Some(home) = home_dir() else {
        return false;
    };
    spec.install_markers
        .iter()
        .any(|marker| home.join(marker).exists())
}

fn roots_view(spec: &AdapterSpec) -> Vec<SkillAdapterRoot> {
    let mut out = Vec::new();
    for root in spec.user_roots.iter() {
        out.push(SkillAdapterRoot {
            source_root_id: root_id(spec, root, None),
            scope: root.scope.to_string(),
            path_template: root.template.to_string(),
            project_scoped: false,
        });
    }
    for root in spec.project_roots.iter() {
        out.push(SkillAdapterRoot {
            source_root_id: root_id(spec, root, None),
            scope: root.scope.to_string(),
            path_template: root.template.to_string(),
            project_scoped: true,
        });
    }
    out
}

/// 生成对外 Adapter 清单（安装检测与身份/授权分离）。
pub fn list_adapter_infos(db: &Db) -> AppResult<Vec<SkillAdapterInfo>> {
    db.with_read(|conn| {
        let mut infos = Vec::with_capacity(SPECS.len());
        for spec in SPECS {
            let identity = identity_for(conn, spec)?;
            let installed = detect_installed(spec);
            let mut diagnostics: Vec<String> =
                spec.diagnostics.iter().map(|d| d.to_string()).collect();
            if !identity.registered {
                diagnostics.push("未在 Task Dock 登记为 Agent 身份；目录发现不代表 Agent 已加载。".into());
            } else if !identity.authorized {
                diagnostics.push("已接入 Task Dock，但当前授权范围为 disabled。".into());
            }
            infos.push(SkillAdapterInfo {
                agent_id: spec.agent_id.to_string(),
                display_name: spec.display_name.to_string(),
                adapter_version: spec.adapter_version.to_string(),
                support: spec.support.to_string(),
                installed,
                registered: identity.registered,
                authorized: identity.authorized,
                roots: roots_view(spec),
                supported_since: spec.supported_since.to_string(),
                evidence_url: spec.evidence_url.to_string(),
                diagnostics,
            });
        }
        Ok(infos)
    })
}

/// 供扫描层复用：按 agentId 过滤规则集合（空/缺省 = 全部）。
pub fn specs_filtered(agent_ids: &Option<Vec<String>>) -> Vec<&'static AdapterSpec> {
    match agent_ids {
        Some(ids) if !ids.is_empty() => SPECS
            .iter()
            .filter(|s| {
                ids.iter()
                    .any(|id| s.agent_id == id || s.aliases.iter().any(|a| *a == id))
            })
            .collect(),
        _ => SPECS.iter().collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::error::AppError;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-b-adapter-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn codex_home_env_overrides_user_root_with_fallback() {
        let spec = find_spec("codex").unwrap();
        let tmp = temp_dir("codex-home");
        std::env::set_var("CODEX_HOME", &tmp);
        let roots = resolve_user_roots(spec);
        assert!(roots.iter().any(|r| r.path == tmp.join("skills")));
        std::env::remove_var("CODEX_HOME");

        let roots = resolve_user_roots(spec);
        assert!(roots.iter().any(|r| r.path.ends_with(".codex/skills")));
        assert!(roots.iter().any(|r| r.path.ends_with(".agents/skills")));
        std::fs::remove_dir_all(tmp).ok();
    }

    #[test]
    fn detection_only_and_unsupported_have_no_filesystem_roots() {
        for id in ["trae", "qoder", "opencode", "dsh", "zcode", "workbuddy"] {
            let spec = find_spec(id).expect(id);
            assert!(resolve_user_roots(spec).is_empty(), "{id} 不得编造固定路径");
            assert!(spec.project_roots.is_empty());
        }
    }

    #[test]
    fn registry_separates_identity_registration_from_local_install() {
        let db = Db::open_in_memory().unwrap();
        let now = super::super::now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at) \
                 VALUES ('row-codex','codex','Codex','hash','readonly',?1,?1)",
                [&now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let infos = list_adapter_infos(&db).unwrap();
        let codex = infos.iter().find(|i| i.agent_id == "codex").unwrap();
        assert!(codex.registered, "真实 mcp_agents 行存在即 registered");
        assert!(codex.authorized, "scope=readonly 即已授权");

        let missing = infos.iter().find(|i| i.agent_id == "claude-code").unwrap();
        assert!(!missing.registered, "无身份行必须显式 false");
        assert!(!missing.authorized);
    }
}
