import ts from "typescript";

// Describe platform semantics, including conditional branches, without exporting JSX or project imports.
const elements = {
  form: "表单", fieldset: "字段组", label: "字段标签", input: "输入框", textarea: "多行文本框",
  select: "选择框", button: "按钮", a: "链接", nav: "导航区", aside: "侧栏", main: "主内容区",
  header: "页头", footer: "页脚", dialog: "对话框", ul: "列表", ol: "有序列表", li: "列表项",
  table: "表格", th: "表头", td: "单元格", dl: "名称与值列表", details: "可折叠详情", summary: "展开摘要",
  img: "图片", video: "视频", canvas: "画布", progress: "进度条", pre: "预格式文本",
  h1: "主标题", h2: "分区标题", h3: "小节标题", h4: "小节标题",
};
const roles = {
  listbox: "选项列表", option: "选项", combobox: "组合框", group: "控件组", radiogroup: "单选组",
  tablist: "标签栏", tab: "标签", tabpanel: "标签内容", menu: "菜单", menuitem: "菜单项",
  status: "状态提示", alert: "警示信息", dialog: "对话框", toolbar: "工具栏", tree: "树形列表",
  treeitem: "树节点", checkbox: "复选框", switch: "开关", slider: "滑块", button: "按钮",
};
const inputs = { checkbox: "复选框", radio: "单选项", search: "搜索框", number: "数值输入框", password: "密码框", file: "文件选择框" };
const events = { onClick: "点击", onChange: "更改", onSubmit: "提交", onKeyDown: "按键", onBlur: "移出焦点", onDrop: "投放" };
const lookup = (dictionary, key) => Object.hasOwn(dictionary, key) ? dictionary[key] : undefined;

export function capturePortableView(declaration, sourceFile) {
  const structure = new Set();
  const actions = new Set();
  function visit(node, container) {
    if (node !== declaration && (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node)) &&
        /^[A-Z]/.test(node.name?.getText(sourceFile) ?? "")) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = ts.isJsxElement(node) ? node.openingElement : node;
      const name = tag.tagName.getText(sourceFile);
      const attrs = tag.attributes.properties.filter(ts.isJsxAttribute);
      const literal = key => {
        const value = attrs.find(a => a.name.getText(sourceFile) === key)?.initializer;
        return value && ts.isStringLiteral(value) ? value.text : undefined;
      };
      const role = lookup(roles, literal("role")) || (name === "input" && lookup(inputs, literal("type"))) || lookup(elements, name);
      if (role) {
        if (structure.size < 20) structure.add(container ? container + "内的" + role : role);
        const label = literal("aria-label") || (ts.isJsxElement(node) && node.children.find(ts.isJsxText)?.text.trim());
        for (const attr of attrs) {
          const event = lookup(events, attr.name.getText(sourceFile));
          if (!event || !attr.initializer || actions.size >= 12 || !ts.isJsxExpression(attr.initializer)) continue;
          const callback = attr.initializer.expression;
          if (!callback) continue;
          const record = expression => {
            const id = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
            if (ts.isIdentifier(id) && /^on[A-Z]/.test(id.text) && actions.size < 12) {
              actions.add(event + role + (label && label.length < 36 ? "「" + label + "」" : "") + "时可触发 " + id.text);
            }
          };
          record(callback);
          function calls(child) {
            if (ts.isCallExpression(child)) record(child.expression);
            ts.forEachChild(child, calls);
          }
          calls(callback);
        }
      }
      if (ts.isJsxElement(node)) {
        for (const child of node.children) visit(child, role || container);
      }
      return;
    }
    ts.forEachChild(node, child => visit(child, container));
  }
  visit(declaration, "");
  return structure.size ? { structure: [...structure], actions: [...actions] } : undefined;
}
