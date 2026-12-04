// Only the opaque unfinished intent belongs in this WebView profile, never the plan or its outcome.
const keyFor = (projectId: string) => `taskdock.projectHub.pendingPlanCreate.v1:${encodeURIComponent(projectId)}`;

function withProjectLock<T>(projectId: string, action: () => T): Promise<T> {
  return navigator.locks
    ? navigator.locks.request(keyFor(projectId), () => action())
    : Promise.resolve().then(action);
}

export function readPendingPlanCreate(projectId: string): string | null {
  const value = localStorage.getItem(keyFor(projectId));
  if (value !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error("本机待确认请求记录无法读取；为避免重复创建，未发起请求");
  }
  return value;
}

export function acquirePendingPlanCreate(projectId: string, generate: () => string) {
  return withProjectLock(projectId, () => {
    const prior = readPendingPlanCreate(projectId);
    if (prior) return { requestId: prior, existing: true };
    const requestId = generate();
    localStorage.setItem(keyFor(projectId), requestId);
    return { requestId, existing: false };
  });
}

export function clearPendingPlanCreate(projectId: string, requestId: string) {
  return withProjectLock(projectId, () => {
    if (readPendingPlanCreate(projectId) === requestId) localStorage.removeItem(keyFor(projectId));
  });
}
