//! 游戏质量操作目录；执行结果与审批不向普通 Agent 开放写入。

use super::super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use crate::mcp::permissions::Capability;

const fn operation(id: &'static str, kind: &'static str, write: bool) -> DomainOperationDef {
    DomainOperationDef {
        id,
        domain: DomainKind::Game,
        access: if write {
            OperationAccess::Write
        } else {
            OperationAccess::Read
        },
        resource_kind: kind,
        permission: if write {
            Capability::ProjectsWrite
        } else {
            Capability::ProjectsRead
        },
        interfaces: if write {
            &[
                Interface::Cli,
                Interface::Mcp,
                Interface::Rest,
                Interface::File,
            ]
        } else {
            &[Interface::Cli, Interface::Mcp, Interface::Rest]
        },
        revision_required: false,
        request_id_required: write,
        max_payload_bytes: if write { Some(64 * 1024) } else { None },
    }
}

pub(crate) const OPERATIONS: &[(&str, &str, DomainOperationDef)] = &[
    (
        "test-case",
        "list",
        operation("game.test_case.list", "game.test_case", false),
    ),
    (
        "test-case",
        "save",
        operation("game.test_case.save", "game.test_case", true),
    ),
    (
        "test-run",
        "list",
        operation("game.test_run.list", "game.test_run", false),
    ),
    (
        "test-fact",
        "list",
        operation("game.test_fact.list", "game.test_fact", false),
    ),
    (
        "test-execution",
        "request",
        operation("game.test_execution.request", "game.test_execution", true),
    ),
    (
        "test-execution",
        "list",
        operation("game.test_execution.list", "game.test_execution", false),
    ),
    (
        "acceptance",
        "list",
        operation("game.acceptance.list", "game.acceptance", false),
    ),
    (
        "release-scope",
        "list",
        operation("game.release_scope.list", "game.release_scope", false),
    ),
    (
        "release-scope",
        "get",
        operation("game.release_scope.get", "game.release_scope", false),
    ),
];

pub(crate) fn find(resource: &str, action: &str) -> Option<&'static DomainOperationDef> {
    OPERATIONS
        .iter()
        .find(|(name, verb, _)| *name == resource && *verb == action)
        .map(|(_, _, def)| def)
}
