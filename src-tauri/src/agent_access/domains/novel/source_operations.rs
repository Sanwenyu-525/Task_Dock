use super::super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use crate::mcp::permissions::Capability;

const fn op(
    id: &'static str,
    resource_kind: &'static str,
    write: bool,
    revision: bool,
) -> DomainOperationDef {
    DomainOperationDef {
        id,
        domain: DomainKind::Novel,
        access: if write {
            OperationAccess::Write
        } else {
            OperationAccess::Read
        },
        resource_kind,
        permission: if write {
            Capability::ProjectsWrite
        } else {
            Capability::ProjectsRead
        },
        interfaces: &[Interface::Cli],
        revision_required: revision,
        request_id_required: write,
        max_payload_bytes: Some(1024 * 1024),
    }
}

pub(crate) const SOURCE_OPERATIONS: &[(&str, DomainOperationDef)] = &[
    (
        "limits",
        op("novel.source.limits", "novel.source_root", false, false),
    ),
    (
        "root-list",
        op("novel.source_root.list", "novel.source_root", false, false),
    ),
    (
        "root-save",
        op("novel.source_root.save", "novel.source_root", true, false),
    ),
    (
        "root-delete",
        op("novel.source_root.delete", "novel.source_root", true, false),
    ),
    (
        "scan-start",
        op("novel.source_scan.start", "novel.source_scan", true, false),
    ),
    (
        "scan-status",
        op(
            "novel.source_scan.status",
            "novel.source_scan",
            false,
            false,
        ),
    ),
    (
        "scan-list",
        op("novel.source_scan.list", "novel.source_scan", false, false),
    ),
    (
        "scan-cancel",
        op("novel.source_scan.cancel", "novel.source_scan", true, false),
    ),
    (
        "file-list",
        op("novel.source_file.list", "novel.source_file", false, false),
    ),
    (
        "file-preview",
        op(
            "novel.source_file.preview",
            "novel.source_file",
            false,
            false,
        ),
    ),
    (
        "import-preview",
        op("novel.import.preview", "novel.import", false, false),
    ),
    (
        "import-apply",
        op("novel.import.apply", "novel.chapter", true, true),
    ),
    (
        "conflict-list",
        op(
            "novel.import_conflict.list",
            "novel.import_conflict",
            false,
            false,
        ),
    ),
    (
        "conflict-resolve",
        op("novel.import_conflict.resolve", "novel.chapter", true, true),
    ),
];

pub(crate) fn source_operation(action: &str) -> Option<&'static DomainOperationDef> {
    SOURCE_OPERATIONS
        .iter()
        .find_map(|(route, def)| (*route == action).then_some(def))
}
