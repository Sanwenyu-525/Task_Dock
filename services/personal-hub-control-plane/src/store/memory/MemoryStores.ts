/** 内存仓储：用于单元测试与集成测试，接口与 PostgreSQL 实现完全一致。 */
import type {
  AuditEvent,
  DeviceRecord,
  PairingInvitationRecord,
  PairingRequestRecord,
  PresenceRecord,
  RemoteSessionRecord,
  RevocationRecord,
} from '../../types.js';
import type {
  AuditStore,
  DeviceStore,
  InvitationStore,
  PairingRequestRepo,
  PresenceStore,
  RevocationStore,
  SessionStore,
  Stores,
} from '../interfaces.js';

const clone = <T>(value: T): T => structuredClone(value);

export class MemoryDeviceStore implements DeviceStore {
  constructor(private readonly map = new Map<string, DeviceRecord>()) {}
  async create(device: DeviceRecord): Promise<DeviceRecord> {
    if (this.map.has(device.deviceId)) {
      throw new Error('DEVICE_ALREADY_EXISTS');
    }
    this.map.set(device.deviceId, clone(device));
    return clone(device);
  }
  async get(deviceId: string): Promise<DeviceRecord | null> {
    const value = this.map.get(deviceId);
    return value ? clone(value) : null;
  }
  async touch(deviceId: string, at: string): Promise<void> {
    const value = this.map.get(deviceId);
    if (value) this.map.set(deviceId, { ...clone(value), lastSeenAt: at });
  }
  async revoke(deviceId: string, at: string): Promise<DeviceRecord | null> {
    const value = this.map.get(deviceId);
    if (!value) return null;
    const updated: DeviceRecord = { ...clone(value), revokedAt: at };
    this.map.set(deviceId, updated);
    return clone(updated);
  }
  async list(): Promise<DeviceRecord[]> {
    return Array.from(this.map.values()).map(clone);
  }
}

export class MemoryInvitationStore implements InvitationStore {
  constructor(private readonly map = new Map<string, PairingInvitationRecord>()) {}
  async create(inv: PairingInvitationRecord): Promise<PairingInvitationRecord> {
    this.map.set(inv.invitationId, clone(inv));
    return clone(inv);
  }
  async get(id: string): Promise<PairingInvitationRecord | null> {
    const value = this.map.get(id);
    return value ? clone(value) : null;
  }
  async update(inv: PairingInvitationRecord): Promise<void> {
    this.map.set(inv.invitationId, clone(inv));
  }
}

export class MemoryPairingRequestStore implements PairingRequestRepo {
  constructor(private readonly map = new Map<string, PairingRequestRecord>()) {}
  async create(request: PairingRequestRecord): Promise<PairingRequestRecord> {
    this.map.set(request.requestId, clone(request));
    return clone(request);
  }
  async get(requestId: string): Promise<PairingRequestRecord | null> {
    const value = this.map.get(requestId);
    return value ? clone(value) : null;
  }
  async update(request: PairingRequestRecord): Promise<void> {
    this.map.set(request.requestId, clone(request));
  }
  async listByIssuer(issuerDeviceId: string): Promise<PairingRequestRecord[]> {
    return Array.from(this.map.values())
      .filter((request) => request.issuerDeviceId === issuerDeviceId)
      .map(clone);
  }
  async findByDeviceAndInvitation(
    invitationId: string,
    deviceId: string,
  ): Promise<PairingRequestRecord | null> {
    const value = Array.from(this.map.values()).find(
      (request) =>
        request.invitationId === invitationId && request.deviceId === deviceId,
    );
    return value ? clone(value) : null;
  }
  async listAwaiting(): Promise<PairingRequestRecord[]> {
    return Array.from(this.map.values())
      .filter((request) => request.status === 'awaiting_pc_approval')
      .map(clone);
  }
}

export class MemorySessionStore implements SessionStore {
  private readonly map = new Map<string, RemoteSessionRecord>();
  async create(session: RemoteSessionRecord): Promise<RemoteSessionRecord> {
    this.map.set(session.sessionId, clone(session));
    return clone(session);
  }
  async get(id: string): Promise<RemoteSessionRecord | null> {
    const value = this.map.get(id);
    return value ? clone(value) : null;
  }
  async update(session: RemoteSessionRecord): Promise<void> {
    this.map.set(session.sessionId, clone(session));
  }
}

export class MemoryPresenceStore implements PresenceStore {
  private readonly map = new Map<string, PresenceRecord>();
  async upsert(presence: PresenceRecord): Promise<PresenceRecord> {
    this.map.set(presence.deviceId, clone(presence));
    return clone(presence);
  }
  async get(deviceId: string): Promise<PresenceRecord | null> {
    const value = this.map.get(deviceId);
    return value ? clone(value) : null;
  }
  async list(): Promise<PresenceRecord[]> {
    return Array.from(this.map.values()).map(clone);
  }
}

export class MemoryRevocationStore implements RevocationStore {
  private readonly rows: RevocationRecord[] = [];
  async create(record: RevocationRecord): Promise<RevocationRecord> {
    this.rows.push(clone(record));
    return clone(record);
  }
  async list(since?: string): Promise<RevocationRecord[]> {
    return this.rows
      .filter((row) => !since || row.revokedAt > since)
      .map(clone);
  }
}

export class MemoryAuditStore implements AuditStore {
  constructor(private readonly rows: AuditEvent[] = []) {}
  async append(event: AuditEvent): Promise<void> {
    this.rows.push(clone(event));
  }
  async list(): Promise<AuditEvent[]> {
    return this.rows.map(clone);
  }
}

// 仓储对外始终克隆记录，写入替换整行。只发布事务改过的行，保留期间的独立注册与在线更新。
function stageRows<T>(live: Map<string, T>) {
  const before = new Map(live);
  const rows = new Map(before);
  function prepare() {
    const changed = [...rows].filter(([id, value]) => before.get(id) !== value);
    if (changed.some(([id]) => live.get(id) !== before.get(id))) {
      throw new Error('PAIRING_CONCURRENT_WRITE');
    }
    return () => {
      for (const [id, value] of changed) live.set(id, value);
    };
  }
  return { rows, prepare };
}

export function createMemoryStores(): Stores {
  const devices = new Map<string, DeviceRecord>();
  const invitations = new Map<string, PairingInvitationRecord>();
  const requests = new Map<string, PairingRequestRecord>();
  const audit: AuditEvent[] = [];
  let tail = Promise.resolve();
  return {
    devices: new MemoryDeviceStore(devices),
    invitations: new MemoryInvitationStore(invitations),
    pairingRequests: new MemoryPairingRequestStore(requests),
    sessions: new MemorySessionStore(),
    presence: new MemoryPresenceStore(),
    revocations: new MemoryRevocationStore(),
    audit: new MemoryAuditStore(audit),
    async withPairingTransaction(work) {
      // 测试仓储内串行执行配对操作，普通读取在提交前始终只能看到旧状态。
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        const stagedDevices = stageRows(devices);
        const stagedInvitations = stageRows(invitations);
        const stagedRequests = stageRows(requests);
        const events: AuditEvent[] = [];
        const result = await work({
          devices: new MemoryDeviceStore(stagedDevices.rows),
          invitations: new MemoryInvitationStore(stagedInvitations.rows),
          pairingRequests: new MemoryPairingRequestStore(stagedRequests.rows),
          audit: new MemoryAuditStore(events),
        });
        const publish = [stagedDevices.prepare(), stagedInvitations.prepare(), stagedRequests.prepare()];
        for (const apply of publish) apply();
        audit.push(...events);
        return result;
      } finally {
        release();
      }
    },
  };
}
