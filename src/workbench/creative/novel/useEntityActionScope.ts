import { useEffect, useRef } from "react";

type Scope = { key: string; active: boolean };
export type EntityActionToken = { scope: Scope };
/** 异步操作只属于启动时的项目代次；旧回调也不能在A→B→A后重新取得执行权。 */
export function useEntityActionScope(key: string) {
  const scopeRef = useRef<Scope>({ key, active: true });
  const operationRef = useRef<EntityActionToken | null>(null);
  if (scopeRef.current.key !== key) {
    scopeRef.current.active = false;
    scopeRef.current = { key, active: true };
  }
  const scope = scopeRef.current;
  useEffect(() => { scope.active = true; return () => { scope.active = false; }; }, [scope]);
  const current = (token: EntityActionToken) => scopeRef.current === token.scope && token.scope.active && operationRef.current === token;
  const pending = () => scopeRef.current === scope && operationRef.current?.scope === scope;
  return {
    active: () => scopeRef.current === scope && scope.active,
    pending,
    current,
    begin(): EntityActionToken | null {
      if (!scope.active || scopeRef.current !== scope || pending()) return null;
      const token = { scope }; operationRef.current = token; return token;
    },
    finish(token: EntityActionToken): boolean {
      const valid = current(token);
      if (operationRef.current === token) operationRef.current = null;
      return valid;
    },
  };
}
