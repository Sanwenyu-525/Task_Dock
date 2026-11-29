# 07 · Agent 接入与组件检索规范

> 文档状态：Proposed
> 文档类型：Integration Specification
> 责任模块：Component Library / Agent System
> 实现状态：planned
> 优先级：P5

## 1. 目标

让 Agent 在生成页面、表单、弹窗和交互控件之前，先查询当前项目已有组件，减少重复造轮子和 UI 风格分叉。

组件库是 Agent 的只读知识来源，不是 Agent 的代码写入代理。

## 2. 接入原则

1. 复用组件库统一索引，不让每个 Agent 单独扫描源码。
2. Agent 查询必须带 source scope。
3. 默认只返回组件元数据、Props、示例和相对路径。
4. 只有用户明确要求时才读取指定源码片段。
5. 不默认把整个组件库或整个源码目录注入上下文。
6. Agent 不得仅凭组件名称推断其真实 Props。
7. 不允许 Agent 通过组件库接口修改用户组件源码。
8. 对解析不完整的组件必须明确标记 `partial`。

## 3. 查询能力建议

后续可以通过 Task Dock 现有 Agent Access / MCP / CLI 能力暴露只读工具。第一阶段不要求立即增加 CLI / MCP 命令。

建议工具：

| 工具 | 参数 | 返回 |
|---|---|---|
| `component_catalog.sources` | scope / projectId | 可用组件源 |
| `component_catalog.search` | query / sourceId / category / framework | 组件摘要列表 |
| `component_catalog.get` | componentId | 组件详情与 Props |
| `component_catalog.usages` | componentId | 使用位置 |
| `component_catalog.dependencies` | componentId | 依赖关系 |
| `component_catalog.tokens` | sourceId / category / theme | Token 列表 |

所有工具均为只读。扫描刷新属于独立受控操作，不应与普通搜索混为一谈。

## 4. 检索排序

建议排序因素：

1. 当前 Task Dock 项目关联的 source；
2. 用户明确指定的 source；
3. 用户级全局 source；
4. Task Dock 内置公共组件；
5. 名称和描述匹配度；
6. Props 与目标使用场景匹配度；
7. 组件是否有完整示例和可预览状态。

不要把“被使用次数最多”直接等同于“最适合当前场景”。

## 5. Agent 返回结构

```json
{
  "componentId": "cmp_...",
  "sourceId": "src_...",
  "name": "PrimaryButton",
  "category": "basic",
  "description": "项目统一主操作按钮",
  "relativeFilePath": "src/components/ui/PrimaryButton.tsx",
  "props": [
    {
      "name": "variant",
      "type": "\"primary\" | \"secondary\"",
      "required": false,
      "defaultValue": "\"primary\"",
      "parseStatus": "complete"
    }
  ],
  "examples": [
    {
      "title": "默认按钮",
      "storyPath": "src/components/ui/PrimaryButton.stories.tsx"
    }
  ],
  "parseStatus": "complete",
  "previewMode": "static"
}
```

返回值应包含 source scope 和扫描时间，避免 Agent 把旧索引当成当前事实。

## 6. Agent 开发约束

Agent 接到 UI 开发任务时：

1. 查询当前项目组件源；
2. 搜索相似组件；
3. 读取匹配组件 Props；
4. 检查已有使用示例；
5. 优先复用现有组件；
6. 确认没有适用组件后才建议新增；
7. 新增组件应遵循项目现有目录、Token 和导出规范；
8. 不得为了复用组件而强行把语义不同的控件合并；
9. 交付时列出复用组件与新增组件。

如果索引未扫描、扫描过期或解析不完整，Agent 必须说明依据不足，不能声称项目没有可复用组件。

## 7. 权限

- 组件源查询权限与文件源码读取权限分开。
- 组件元数据可按 source scope 授权。
- 源码读取必须经过现有文件访问授权。
- 不允许通过组件库工具绕过项目文件权限。
- 不向无权限 Agent 暴露绝对路径、其他项目组件名称或私有源码。
- Agent 查询不得触发外部预览服务器启动。
- Agent 不得触发 npm install 或用户脚本执行。

## 8. 验收标准

1. Agent 可以按当前项目作用域检索组件。
2. 返回 Props 与组件索引一致。
3. 同名组件跨项目不串数据。
4. 未授权 source 不可查询。
5. 解析不完整时返回 partial 状态。
6. Agent 能优先复用已有组件并引用正确源码路径。
7. Agent 不会通过组件库接口写入或执行用户项目代码。
