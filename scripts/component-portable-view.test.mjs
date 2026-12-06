import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { capturePortableView } from "./component-portable-view.mjs";

test("记录所选组件内的控件语义与公开回调，隔离相邻和内嵌组件", () => {
  const source = ts.createSourceFile("fixture.tsx", `
    function Shelf({ onPick, onFilter, visible }) {
      const Other = () => <table onClick={onUnrelated}/>;
      return <aside><input type="search" onChange={onFilter}/>
        {visible && <div role="listbox"><button onClick={() => onPick(1)}>选择</button></div>}
      </aside>;
    }
    function Elsewhere() { return <dialog/>; }
  `, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assert.deepEqual(capturePortableView(source.statements[0], source), {
    structure: ["侧栏", "侧栏内的搜索框", "侧栏内的选项列表", "选项列表内的按钮"],
    actions: ["更改搜索框时可触发 onFilter", "点击按钮「选择」时可触发 onPick"],
  });
});
