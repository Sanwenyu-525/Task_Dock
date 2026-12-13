//! 各语言的关键字/类型/布尔词表与语法表（`GRAMMARS`）。
//!
//! 词表只服务视觉提示：命中就给语义色，不参与任何业务判断。

import type { HighlightLanguage } from "./codeHighlightTypes";

// ── 语言词表 ────────────────────────────────────────────────────────────

export interface Grammar {
  keywords: Set<string>;
  types: Set<string>;
  booleans: Set<string>;
  lineComment: string[];
  block?: [string, string];
  quotes: string[];
  caseInsensitive?: boolean;
}

function words(raw: string): Set<string> {
  return new Set(raw.split(/\s+/).filter(Boolean));
}

const C_LIKE_KEYWORDS = words(`
  abstract as async await break case catch class const continue debugger declare default delete do else enum
  export extends finally for from function get if implements import in instanceof interface let namespace new
  of package private protected public readonly return set static super switch this throw try type typeof var
  void while with yield override satisfies keyof infer asserts is
`);

const C_LIKE_TYPES = words(`
  any unknown never string number boolean object symbol bigint true false null undefined void Array Promise Map Set
  Record Partial Readonly Pick Omit jQuery HTMLElement Element Event MouseEvent KeyboardEvent
`);

const PYTHON = words(`
  and as assert async await break class continue def del elif else except finally for from global if import in is
  lambda nonlocal not or pass raise return try while with yield match case self cls
`);

const RUST = words(`
  as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut
  pub ref return self Self static struct super trait type unsafe use where while yield macro_rules
`);

const RUST_TYPES = words(`
  i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc
  HashMap HashSet BTreeMap Path PathBuf Cow
`);

const JAVA = words(`
  abstract assert break case catch class continue default do else enum extends final finally for if implements
  import instanceof interface native new package private protected public return static strictfp super switch
  synchronized throw throws transient try volatile while record sealed permits var yield
`);

const GO = words(`
  break case chan const continue default defer else fallthrough for func go goto if import interface map
  package range return select struct switch type var nil
`);

const C = words(`
  auto break case char const continue default do double else enum extern float for goto if inline int long
  register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while
  include define ifdef ifndef endif pragma
`);

const SHELL = words(`
  if then else elif fi for while until do done case esac function in select time export local readonly declare
  unset shift return exit set unset trap source alias echo printf cd pwd test
`);

const POWERSHELL = words(`
  begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for
  foreach from function hidden if in param process return static switch throw trap try until using var while
  workflow
`);

const SQL = words(`
  select from where insert into values update set delete create table alter drop index view join left right
  inner outer full on as and or not null is in like between group by order having limit offset union all
  distinct case when then else end primary key foreign references default unique check constraint
`);

const TS: Grammar = {
  keywords: C_LIKE_KEYWORDS,
  types: C_LIKE_TYPES,
  booleans: words("true false null undefined"),
  lineComment: ["//"],
  block: ["/*", "*/"],
  quotes: ['"', "'", "`"],
};

export const GRAMMARS: Partial<Record<HighlightLanguage, Grammar>> = {
  ts: TS,
  js: { ...TS, types: words("Array Promise Map Set Object String Number Boolean Date RegExp Error") },
  python: {
    keywords: PYTHON,
    types: words("int float str bool list dict set tuple bytes object Exception"),
    booleans: words("True False None"),
    lineComment: ["#"],
    quotes: ['"', "'"],
  },
  rust: {
    keywords: RUST,
    types: RUST_TYPES,
    booleans: words("true false"),
    lineComment: ["//"],
    block: ["/*", "*/"],
    quotes: ['"', "'"],
  },
  java: {
    keywords: JAVA,
    types: words("String Integer Long Double Float Boolean Object List Map Set"),
    booleans: words("true false null"),
    lineComment: ["//"],
    block: ["/*", "*/"],
    quotes: ['"', "'"],
  },
  go: {
    keywords: GO,
    types: words("string int int64 float64 bool byte rune error any"),
    booleans: words("true false nil"),
    lineComment: ["//"],
    block: ["/*", "*/"],
    quotes: ['"', "'", "`"],
  },
  c: {
    keywords: C,
    types: words("int char float double void long short unsigned signed size_t bool"),
    booleans: words("true false NULL"),
    lineComment: ["//"],
    block: ["/*", "*/"],
    quotes: ['"', "'"],
  },
  cpp: {
    keywords: words(`${[...C].join(" ")} class namespace template typename public private protected virtual override noexcept constexpr auto nullptr`),
    types: words("string vector map set unique_ptr shared_ptr size_t int32_t uint32_t"),
    booleans: words("true false nullptr NULL"),
    lineComment: ["//"],
    block: ["/*", "*/"],
    quotes: ['"', "'"],
  },
  shell: {
    keywords: SHELL,
    types: words("PATH HOME USER PWD"),
    booleans: words("true false"),
    lineComment: ["#"],
    quotes: ['"', "'"],
  },
  powershell: {
    keywords: POWERSHELL,
    types: words("string int bool array hashtable pscustomobject"),
    booleans: words("$true $false $null"),
    lineComment: ["#"],
    block: ["<#", "#>"],
    quotes: ['"', "'"],
  },
  sql: {
    keywords: SQL,
    types: words("int integer varchar text timestamp date boolean decimal numeric bigint json uuid"),
    booleans: words("true false null"),
    lineComment: ["--"],
    block: ["/*", "*/"],
    quotes: ["'", '"'],
    caseInsensitive: true,
  },
};
