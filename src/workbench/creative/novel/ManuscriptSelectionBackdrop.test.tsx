// @vitest-environment jsdom
import { fireEvent, render, cleanup } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import backdropCss from "./ManuscriptSelectionBackdrop.css?raw";
import { ManuscriptSelectionBackdrop, readManuscriptTextSelection, type ManuscriptSavedMark } from "./ManuscriptSelectionBackdrop";
const draft="第一段正文，沈临推开门。\n第二段正文，风灌进走廊。";
function Fixture({text=draft,ranges=[]}:{text?:string;ranges?:readonly ManuscriptSavedMark[]}){
  const editor=useRef<HTMLTextAreaElement>(null);
  return <div className="manuscript-textarea-stack"><ManuscriptSelectionBackdrop editor={editor} text={text} ranges={ranges}/><textarea ref={editor} aria-label="章节正文" className="manuscript-textarea" value={text} onChange={()=>{}}/></div>;
}
afterEach(cleanup);
describe("native selection and saved evidence marks",()=>{
  it("clamps valid noncollapsed textarea offsets",()=>{
    expect(readManuscriptTextSelection(null,10)).toBeNull();expect(readManuscriptTextSelection({selectionStart:4,selectionEnd:4},10)).toBeNull();expect(readManuscriptTextSelection({selectionStart:2,selectionEnd:6},10)).toEqual({start:2,end:6});expect(readManuscriptTextSelection({selectionStart:3,selectionEnd:99},10)).toEqual({start:3,end:10});expect(readManuscriptTextSelection({selectionStart:20,selectionEnd:30},10)).toBeNull();
  });
  it("drag/select/release never creates a persistent yellow mark or changes text/offsets",()=>{
    const {container}=render(<Fixture/>);const input=container.querySelector("textarea")!;
    fireEvent.mouseDown(input,{button:0});input.setSelectionRange(2,8);fireEvent.select(input);expect(container.querySelector("mark")).toBeNull();
    fireEvent.mouseUp(input,{button:0});expect(container.querySelector("mark")).toBeNull();expect(input.value).toBe(draft);expect([input.selectionStart,input.selectionEnd]).toEqual([2,8]);
    expect(backdropCss).not.toMatch(/::selection\s*\{[^}]*background(?:-color)?:\s*transparent/i);
  });
  it("explicit saved mark ranges have independent kinds, correct full text and overlap priority",()=>{
    const {container}=render(<Fixture ranges={[{start:0,end:3,kind:"excerpt"},{start:2,end:5,kind:"annotation"},{start:4,end:7,kind:"review"}]}/>);
    const backdrop=container.querySelector(".manuscript-selection-backdrop")!;
    expect(backdrop.textContent).toBe(draft);expect(backdrop.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop.querySelector('[data-kind="excerpt"]')?.textContent).toBe(draft.slice(0,2));
    expect(Array.from(backdrop.querySelectorAll('[data-kind="annotation"]')).map(x=>x.textContent).join("")).toBe(draft.slice(2,4));
    expect(Array.from(backdrop.querySelectorAll('[data-kind="review"]')).map(x=>x.textContent).join("")).toBe(draft.slice(4,7));
    expect(backdropCss).toContain("--status-warning-soft");expect(backdropCss).toContain("--status-success-soft");expect(backdropCss).toContain("--status-danger-soft");
  });
  it("certain historical anchors use a neutral legacy mark; explicit excerpt takes priority on overlap",()=>{
    const {container}=render(<Fixture ranges={[{start:0,end:3,kind:"legacy"},{start:2,end:5,kind:"excerpt"}]}/>);
    expect(container.querySelector('[data-kind="legacy"]')?.textContent).toBe(draft.slice(0,2));
    expect(Array.from(container.querySelectorAll('[data-kind="excerpt"]')).map(x=>x.textContent).join("")).toBe(draft.slice(2,5));
    const legacyRule=backdropCss.match(/\[data-kind="legacy"\]\s*\{([^}]+)\}/)?.[1];
    expect(legacyRule).toContain("--color-bg-hover");
    expect(legacyRule).not.toMatch(/status-(success|warning|danger)/);
  });
  it("ignores invalid ranges rather than clamping stale evidence; backdrop follows local scroll",()=>{
    const {container,rerender}=render(<Fixture ranges={[{start:2,end:6,kind:"annotation"}]}/>);const input=container.querySelector("textarea")!;const backdrop=container.querySelector(".manuscript-selection-backdrop") as HTMLElement;
    Object.defineProperty(input,"clientWidth",{configurable:true,value:612});input.scrollTop=48;fireEvent.scroll(input);expect(backdrop.style.width).toBe("612px");expect(backdrop.scrollTop).toBe(48);
    rerender(<Fixture text="短" ranges={[{start:2,end:6,kind:"annotation"}]}/>);expect(container.querySelector("mark")).toBeNull();
  });
});
