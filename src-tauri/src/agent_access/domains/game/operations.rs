//! 游戏领域各接入面的操作目录。

use crate::mcp::permissions::Capability;

use super::super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use super::MAX_CREATE_PAYLOAD_BYTES;

pub const OPERATIONS: &[DomainOperationDef] = &[
    DomainOperationDef {
        id: "game.facts.get",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.facts",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.facts.confirm",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.facts",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        // 仅首次创建不需要版本；已有事实必须提供 ID 和当前版本。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.asset.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.asset",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.asset.save",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.asset",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        // 新建没有旧版本；更新必须在领域核心提供 expected_revision。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.build.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.build",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.test.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.test",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.build.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.build",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.test.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.test",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.handoff.get",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.handoff",
        permission: Capability::HandoffsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.delivery.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.delivery",
        permission: Capability::HandoffsWrite,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        // 交接版本与对象 revision 由领域核心复核；通用 revision 字段不适用。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
];

const fn cli_op(
    id: &'static str,
    resource_kind: &'static str,
    access: OperationAccess,
    revision_required: bool,
) -> DomainOperationDef {
    let write = matches!(access, OperationAccess::Write);
    DomainOperationDef {
        id,
        domain: DomainKind::Game,
        access,
        resource_kind,
        permission: if write {
            Capability::ProjectsWrite
        } else {
            Capability::ProjectsRead
        },
        interfaces: if write {
            &[Interface::Cli]
        } else {
            &[Interface::Cli, Interface::Mcp, Interface::Rest]
        },
        revision_required,
        request_id_required: write,
        max_payload_bytes: if write {
            Some(MAX_CREATE_PAYLOAD_BYTES)
        } else {
            None
        },
    }
}

pub(crate) const PROJECT_OPERATIONS: &[(&str, &str, DomainOperationDef)] = &[
    (
        "requirement",
        "list",
        cli_op(
            "game.requirement.list",
            "game.requirement",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "requirement",
        "get",
        cli_op(
            "game.requirement.get",
            "game.requirement",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "requirement",
        "targets",
        cli_op(
            "game.requirement.targets",
            "game.requirement",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "requirement",
        "create",
        DomainOperationDef {
            max_payload_bytes: Some(1024 * 1024),
            ..cli_op(
                "game.requirement.create",
                "game.requirement",
                OperationAccess::Write,
                false,
            )
        },
    ),
    (
        "requirement",
        "update",
        DomainOperationDef {
            max_payload_bytes: Some(1024 * 1024),
            ..cli_op(
                "game.requirement.update",
                "game.requirement",
                OperationAccess::Write,
                true,
            )
        },
    ),
    (
        "requirement",
        "link",
        cli_op(
            "game.requirement.link",
            "game.requirement",
            OperationAccess::Write,
            false,
        ),
    ),
    (
        "requirement",
        "unlink",
        cli_op(
            "game.requirement.unlink",
            "game.requirement",
            OperationAccess::Write,
            false,
        ),
    ),
    (
        "lifecycle",
        "get",
        cli_op(
            "game.lifecycle.get",
            "game.lifecycle",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "lifecycle",
        "history",
        cli_op(
            "game.lifecycle.history",
            "game.lifecycle",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "lifecycle",
        "record",
        DomainOperationDef {
            max_payload_bytes: Some(96 * 1024),
            ..cli_op(
                "game.lifecycle.record",
                "game.lifecycle",
                OperationAccess::Write,
                true,
            )
        },
    ),
    (
        "lifecycle",
        "review",
        cli_op(
            "game.lifecycle.review",
            "game.lifecycle",
            OperationAccess::Write,
            true,
        ),
    ),
    (
        "lifecycle",
        "iterate",
        cli_op(
            "game.lifecycle.iterate",
            "game.lifecycle",
            OperationAccess::Write,
            true,
        ),
    ),
    (
        "content",
        "list",
        cli_op(
            "game.content.object.list",
            "game.content.object",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "content",
        "get",
        cli_op(
            "game.content.object.get",
            "game.content.object",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "content",
        "save",
        DomainOperationDef {
            interfaces: &[
                Interface::Cli,
                Interface::Mcp,
                Interface::Rest,
                Interface::File,
            ],
            max_payload_bytes: Some(1024 * 1024),
            ..cli_op(
                "game.content.object.save",
                "game.content.object",
                OperationAccess::Write,
                false,
            )
        },
    ),
    (
        "design",
        "list",
        cli_op(
            "game.design.version.list",
            "game.design.version",
            OperationAccess::Read,
            false,
        ),
    ),
    (
        "design",
        "create",
        cli_op(
            "game.design.version.create",
            "game.design.version",
            OperationAccess::Write,
            true,
        ),
    ),
    (
        "design",
        "approve",
        cli_op(
            "game.design.version.approve",
            "game.design.version",
            OperationAccess::Write,
            true,
        ),
    ),
];

pub(crate) fn project_operation(
    resource: &str,
    action: &str,
) -> Option<&'static DomainOperationDef> {
    PROJECT_OPERATIONS
        .iter()
        .find(|(name, verb, _)| *name == resource && *verb == action)
        .map(|(_, _, def)| def)
        .or_else(|| super::access_operations::find(resource, action))
}
