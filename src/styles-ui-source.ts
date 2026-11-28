//! 测试专用：把 styles-ui.css 的功能域文件按入口导入顺序拼成一份文本。
//! 生产代码只导入 styles-ui.css（聚合入口）；测试需要原始规则文本做契约断言，
//! 因此集中在这里拼接，避免每个测试各写 8 条 ?raw 导入。
import accessibilityCss from "./styles-ui/accessibility.css?raw";
import chromeCss from "./styles-ui/chrome.css?raw";
import datePickerCss from "./styles-ui/date-picker.css?raw";
import dialogCss from "./styles-ui/dialog.css?raw";
import dropdownCss from "./styles-ui/dropdown.css?raw";
import formControlsCss from "./styles-ui/form-controls.css?raw";
import overlayCss from "./styles-ui/overlay.css?raw";
import primitivesCss from "./styles-ui/primitives.css?raw";

export const stylesUiCss = [
  primitivesCss,
  overlayCss,
  dropdownCss,
  formControlsCss,
  dialogCss,
  datePickerCss,
  chromeCss,
  accessibilityCss,
].join("\n");
