export const messages = {
  // Capability center MCP workspace messages (per-domain file)

  // General state
  "cap.mcp.loading": "Loading…",
  "cap.mcp.empty.action": "Add external MCP server",
  "cap.mcp.transport": "Transport",
  "cap.mcp.detailTabs": "Server detail sections",

  // Overview
  "cap.mcp.tab.overview": "Overview",
  "cap.mcp.outcome.indeterminate": "Outcome unknown; the call may have taken effect",
  "cap.mcp.tab.history": "Debug & call history",
  "cap.mcp.serverInfo": "Server info",
  "cap.mcp.counts": "Capabilities",
  "cap.mcp.resourceCount": "{count} resources",
  "cap.mcp.promptCount": "{count} prompts",
  "cap.mcp.staleHint": "Connection status and tool list may be stale; run a connection test again.",
  "cap.mcp.securityNote": "Security note",
  "cap.mcp.securityNoteBody":
    "Tools, resources and prompts returned by external servers are shown as untrusted data. Risk levels come from static backend analysis; tool-reported annotations are hints only and are not authorization or a security boundary.",

  // Tools / debugger
  "cap.mcp.tool.trusted": "Trusted",
  "cap.mcp.tool.annotations": "Annotations (untrusted hints)",
  "cap.mcp.tool.annotationsHint": "ToolAnnotations are self-reported untrusted hints, not a security boundary.",
  "cap.mcp.risk.mediumFirstConfirm": "Medium risk: confirm before the first successful call.",
  "cap.mcp.risk.unknownFirstConfirm": "Unknown risk: confirm before the first successful call.",
  "cap.mcp.risk.highEveryConfirm": "High risk: every call requires a fresh backend confirmation token.",
  "cap.mcp.allowHighRiskIsPreference":
    "\"Allow high-risk tools\" is a preference only, not execution authorization; every high-risk call still relies on a backend-issued token.",
  "cap.mcp.schemaForm": "Form",
  "cap.mcp.jsonMode": "JSON",
  "cap.mcp.argsMode": "Argument editing mode",
  "cap.mcp.noSchema": "This tool does not declare an input schema.",
  "cap.mcp.fieldType.string": "Text",
  "cap.mcp.fieldType.number": "Number",
  "cap.mcp.fieldType.boolean": "Boolean",
  "cap.mcp.fieldType.enum": "Enum",
  "cap.mcp.fieldType.array": "Array JSON",
  "cap.mcp.fieldType.object": "Object JSON",
  "cap.mcp.fieldType.unknown": "Raw JSON",
  "cap.mcp.validation.required": "\"{field}\" is required",
  "cap.mcp.validation.type": "\"{field}\" should be of type {type}",
  "cap.mcp.validation.enum": "\"{field}\" is not in the allowed list",
  "cap.mcp.validation.number": "\"{field}\" is not a valid number",
  "cap.mcp.validation.invalidJson": "\"{field}\" is not valid JSON",
  "cap.mcp.request": "Request",
  "cap.mcp.response": "Response",
  "cap.mcp.response.formatted": "Formatted JSON",
  "cap.mcp.response.raw": "Raw text",
  "cap.mcp.response.copy": "Copy",
  "cap.mcp.response.duration": "Duration {duration} ms",
  "cap.mcp.response.empty": "Not called yet; submit arguments for a tool to see the response here.",
  "cap.mcp.response.isError": "Tool returned an error",
  "cap.mcp.confirmPanel.title": "Confirm before running",
  "cap.mcp.confirmPanel.detail": "Tool \"{tool}\" risk level {risk}; arguments: {args}",
  "cap.mcp.confirmPanel.confirm": "Confirm & run",
  "cap.mcp.outcome.disabled": "Disabled: every execution entry will be rejected by the backend",
  "cap.mcp.outcome.denied": "The backend denied this call",
  "cap.mcp.outcome.error": "Call failed",
  "cap.mcp.disabledHint": "Enable this server before testing or calling tools; the backend also rejects execution entries for disabled servers.",

  // Resources / Prompts (reading/fetching not implemented in this version)
  "cap.mcp.resources.unsupported": "Reading resources is not supported in this version",
  "cap.mcp.resources.unsupportedHint":
    "This is the list declared by the server; content reading is not implemented yet, so no resource content is fabricated.",
  "cap.mcp.copyUri": "Copy URI",
  "cap.mcp.prompts.unsupported": "Fetching prompt details is not supported in this version",
  "cap.mcp.prompts.unsupportedHint":
    "This is the list declared by the server; argument details and body preview are not implemented yet, so no prompt content is fabricated.",
  "cap.mcp.copyName": "Copy name",

  // Call history
  "cap.mcp.history.argsNote": "For security and privacy, call bodies and arguments are not stored in history; only recorded metadata is shown here.",
  "cap.mcp.history.id": "Record ID",
  "cap.mcp.history.tool": "Tool",
  "cap.mcp.history.time": "Time",
  "cap.mcp.history.result": "Result",
  "cap.mcp.history.error": "Error",
  "cap.mcp.history.loadMore": "Load more",
};
