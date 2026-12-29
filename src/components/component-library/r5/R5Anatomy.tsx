//! 逐组件锚定的结构解剖示意：编号标记作为目标部位子节点，随部位定位而非固定坐标。
import type { ReactNode } from "react";
import { R5Icon } from "./R5Icon";
import { kindOf } from "./r5Model";
import type { R5Asset } from "./r5Types";

function Pin({ place, children }: { place: string; children: ReactNode }) {
  return <span className={`ana-pin ${place}`}>{children}</span>;
}

export function R5Anatomy({ asset }: { asset: R5Asset }) {
  const kind = kindOf(asset);
  if (kind === "button") {
    return (
      <div className="ana-scene" data-ana-kind="button">
        <div className="ana-btnstack">
          <span className="ana-btn5 ana-part">
            <Pin place="tr">1</Pin>
            <span className="ana-ico ana-part"><R5Icon name="plus" size={15} /><Pin place="tb">2</Pin></span>
            <span className="ana-part">创建任务<Pin place="bb">3</Pin></span>
          </span>
          <span className="ana-btn5 load">
            <span className="ana-spin ana-part"><span className="spinner5" /><Pin place="tl">4</Pin></span>
            <span>处理中…</span>
          </span>
        </div>
      </div>
    );
  }
  if (kind === "select") {
    return (
      <div className="ana-scene" data-ana-kind="select">
        <div className="ana-fieldwrap">
          <span className="ana-flabel ana-part"><Pin place="tl">1</Pin>优先级</span>
          <div className="ana-selectbox">
            <span className="ana-selval ana-part"><Pin place="lft">2</Pin>P2 · 中</span>
            <span className="ana-chev ana-part"><R5Icon name="down" size={15} /><Pin place="rgt">3</Pin></span>
          </div>
          <div className="ana-drop ana-part">
            <Pin place="br">4</Pin>
            <span className="ana-opt">P1 · 高</span>
            <span className="ana-opt on">P2 · 中<R5Icon name="check" size={14} /></span>
            <span className="ana-opt">P3 · 低</span>
          </div>
        </div>
      </div>
    );
  }
  if (kind === "switch") {
    return (
      <div className="ana-scene" data-ana-kind="switch">
        <div className="ana-switchrow">
          <span className="ana-track ana-part">
            <Pin place="tl">1</Pin>
            <span className="ana-thumb ana-part"><Pin place="br">2</Pin></span>
          </span>
          <div className="ana-switchtext">
            <span className="ana-slabel ana-part"><Pin place="tb">4</Pin>自动保存</span>
            <span className="ana-sstate ana-part">已开启<Pin place="rgt">3</Pin></span>
          </div>
        </div>
      </div>
    );
  }
  if (kind === "search") {
    return (
      <div className="ana-scene" data-ana-kind="search">
        <div className="ana-searchcol">
          <div className="ana-searchfield">
            <span className="ana-sico ana-part"><R5Icon name="search" size={16} /><Pin place="tb">1</Pin></span>
            <span className="ana-sinput ana-part"><span className="ana-sval">version</span><Pin place="tb">2</Pin></span>
            <span className="ana-sclear ana-part"><R5Icon name="x" size={13} /><Pin place="tb">3</Pin></span>
          </div>
          <span className="ana-shelp ana-part">按名称或路径匹配<Pin place="rgt">4</Pin></span>
        </div>
      </div>
    );
  }
  if (kind === "dialog" || kind === "confirm") {
    const confirm = kind === "confirm";
    return (
      <div className="ana-scene" data-ana-kind={kind}>
        <div className="ana-modal">
          <div className="ana-mhead">
            <span className="ana-mtitle ana-part"><Pin place="tb">1</Pin>{confirm ? "确认删除" : "编辑名称"}</span>
            <span className="ana-mclose ana-part"><R5Icon name="x" size={14} /><Pin place="tb">4</Pin></span>
          </div>
          <div className="ana-mbody ana-part">
            <Pin place="bl">2</Pin>
            {confirm ? (
              <span className="ana-mtext">删除这条记录？删除后不可恢复。</span>
            ) : (
              <>
                <label className="ana-mlab">名称</label>
                <span className="ana-minput">Q4 发布计划</span>
                <span className="ana-mlab">仅修改当前记录的名称。</span>
              </>
            )}
          </div>
          <div className="ana-mfoot ana-part">
            <Pin place="br">3</Pin>
            <span className="ana-mbtn">取消</span>
            <span className={`ana-mbtn ${confirm ? "dan" : "pri"}`}>{confirm ? "删除" : "保存"}</span>
          </div>
        </div>
      </div>
    );
  }
  if (kind === "tabs") {
    return (
      <div className="ana-scene" data-ana-kind="tabs">
        <div className="ana-tabbox">
          <div className="ana-tabbar ana-part">
            <Pin place="br">2</Pin>
            <span className="ana-tabitem">概览</span>
            <span className="ana-tabitem on ana-part">
              <Pin place="tb">1</Pin>详情
              <span className="ana-tabline"><Pin place="bb">3</Pin></span>
            </span>
            <span className="ana-tabitem">记录</span>
          </div>
          <div className="ana-tabcontent ana-part">
            <Pin place="tr">4</Pin>
            <b>详情</b>
            <span>当前页签对应的内容面板</span>
          </div>
        </div>
      </div>
    );
  }
  if (kind === "table") {
    return (
      <div className="ana-scene" data-ana-kind="table">
        <div className="ana-listcard">
          <div className="ana-lhead">
            <span className="ana-ltitle ana-part"><Pin place="tl">1</Pin>版本发布计划</span>
            <span className="ana-lcount">12 项</span>
          </div>
          <div className="ana-lcols ana-part"><Pin place="tr">2</Pin><span>名称</span><span>状态</span></div>
          <div className="ana-lbodywrap">
            <div className="ana-lbody">
              {[
                ["资产 A", "已登记"],
                ["资产 B", "待确认"],
                ["资产 C", "已登记"],
                ["资产 D", "待确认"],
                ["资产 E", "已登记"],
              ].map(([name, status]) => (
                <div className="ana-lrow" key={name}><span>{name}</span><span>{status}</span></div>
              ))}
            </div>
            <span className="ana-scrollbar" />
            <Pin place="br">4</Pin>
            <Pin place="lft">3</Pin>
          </div>
        </div>
      </div>
    );
  }
  return null;
}