import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeps } from '../../src/app.js';
import { testConfig } from '../../src/config.js';
import {
  PairingDecideSchema,
  PairingRequestSchema,
  PairingStatusQuerySchema,
} from '../../src/schema/validation.js';
import {
  createMemoryStores,
  MemoryAuditStore,
  MemoryDeviceStore,
  MemoryInvitationStore,
  MemoryPairingRequestStore,
} from '../../src/store/memory/MemoryStores.js';
import {
  baseFields,
  createIdentity,
  decideRequestBody,
  pairingRequestBody,
  pairingStatusBody,
  registerIdentity,
} from '../helpers.js';

async function pending() {
  const stores = createMemoryStores();
  const deps = createDeps(testConfig(), stores);
  const hub = createIdentity();
  const phone = createIdentity();
  await registerIdentity(deps, hub);
  const { invitation, invitationSecret } = await deps.pairings.createInvitation(
    hub.signed({ issuerDeviceId: hub.deviceId, ...baseFields() }),
  );
  const { invitationId } = invitation;
  const submit = (identity = phone, secret = invitationSecret) => deps.pairingRequests.submitRequest(
    PairingRequestSchema.parse(pairingRequestBody(identity, invitationId, secret)),
  );
  const { requestId } = await submit();
  const decide = (approved: boolean, id = requestId) => deps.pairingRequests.decideRequest(
    PairingDecideSchema.parse(decideRequestBody(hub, id, approved)),
  );
  const poll = () => deps.pairingRequests.getRequestStatus(
    PairingStatusQuerySchema.parse(pairingStatusBody(phone, requestId)),
  );
  return { stores, deps, hub, phone, requestId, invitationId, submit, decide, poll };
}

afterEach(() => vi.restoreAllMocks());

describe('配对审批的原子提交', () => {
  it.each([
    ['批准时邀请写入', true, () => vi.spyOn(MemoryInvitationStore.prototype, 'update')],
    ['批准时设备写入', true, () => vi.spyOn(MemoryDeviceStore.prototype, 'create')],
    ['批准时消费审计', true, () => vi.spyOn(MemoryAuditStore.prototype, 'append')],
    ['批准时申请写入', true, () => vi.spyOn(MemoryPairingRequestStore.prototype, 'update')],
    ['拒绝时邀请写入', false, () => vi.spyOn(MemoryInvitationStore.prototype, 'update')],
    ['拒绝时申请写入', false, () => vi.spyOn(MemoryPairingRequestStore.prototype, 'update')],
    ['拒绝时审计写入', false, () => vi.spyOn(MemoryAuditStore.prototype, 'append')],
  ] as const)('%s失败后保持待审，可使用新签名重试', async (_, approved, inject) => {
    const h = await pending();
    const { invitations, pairingRequests, devices, audit } = h.stores;
    const before = await audit.list();
    inject().mockRejectedValueOnce(new Error('injected failure'));
    await expect(h.decide(approved)).rejects.toThrow('injected failure');
    expect(await invitations.get(h.invitationId)).toMatchObject({
      status: 'pending', consumedAt: null,
    });
    expect(await pairingRequests.get(h.requestId)).toMatchObject({
      status: 'awaiting_pc_approval', decidedAt: null, decidedBy: null,
    });
    expect(await devices.get(h.phone.deviceId)).toBeNull();
    expect(await audit.list()).toEqual(before);
    await expect(h.decide(approved)).resolves.toMatchObject({
      status: approved ? 'approved' : 'rejected',
    });
    await expect(h.poll()).resolves.toMatchObject({ status: approved ? 'approved' : 'rejected' });
  });

  it('最终审计前的外部读取看不到中间态，失败后原 nonce 仍受重放保护', async () => {
    const h = await pending();
    const { invitations, pairingRequests, devices, audit } = h.stores;
    const decision = PairingDecideSchema.parse(decideRequestBody(h.hub, h.requestId, true));
    const before = await audit.list();
    const append = MemoryAuditStore.prototype.append;
    vi.spyOn(MemoryAuditStore.prototype, 'append')
      .mockImplementationOnce(append)
      .mockImplementationOnce(async (event) => {
        expect(event.eventType).toBe('PAIRING_APPROVED');
        expect((await invitations.get(h.invitationId))?.status).toBe('pending');
        expect((await pairingRequests.get(h.requestId))?.status).toBe('awaiting_pc_approval');
        expect(await devices.get(h.phone.deviceId)).toBeNull();
        expect(await audit.list()).toEqual(before);
        throw new Error('final audit failure');
      });
    const decide = () => h.deps.pairingRequests.decideRequest(decision);
    await expect(decide()).rejects.toThrow('final audit failure');
    await expect(decide()).rejects.toMatchObject({ code: 'REPLAY_DETECTED' });
    expect(await audit.list()).toEqual(before);
    await expect(h.decide(true)).resolves.toMatchObject({ status: 'approved' });
  });

  it('同一申请并发批准与拒绝只有一方提交', async () => {
    const h = await pending();
    const decisions = await Promise.allSettled([h.decide(true), h.decide(false)]);
    expect(decisions.filter(d => d.status === 'fulfilled')).toHaveLength(1);
    expect(decisions.find(d => d.status === 'rejected')?.reason).toMatchObject({
      code: 'INVITATION_NOT_PENDING',
    });
    const approved = decisions[0].status === 'fulfilled';
    expect((await h.stores.invitations.get(h.invitationId))?.status)
      .toBe(approved ? 'consumed' : 'revoked');
    expect((await h.stores.pairingRequests.get(h.requestId))?.status)
      .toBe(approved ? 'approved' : 'rejected');
    expect(Boolean(await h.stores.devices.get(h.phone.deviceId))).toBe(approved);
  });

  it('审批期间独立注册同一设备时保留已提交的设备和审计', async () => {
    const h = await pending();
    const create = MemoryDeviceStore.prototype.create;
    vi.spyOn(MemoryDeviceStore.prototype, 'create')
      .mockImplementationOnce(async function (this: MemoryDeviceStore, device) {
        const staged = await create.call(this, device);
        await registerIdentity(h.deps, h.phone);
        return staged;
      });
    await expect(h.decide(true)).rejects.toThrow('PAIRING_CONCURRENT_WRITE');
    const registered = await h.stores.devices.get(h.phone.deviceId);
    expect(registered?.displayName).toBe('Test Hub');
    expect((await h.stores.audit.list()).at(-1)?.eventType).toBe('DEVICE_REGISTERED');
    expect((await h.stores.invitations.get(h.invitationId))?.status).toBe('pending');
    await expect(h.poll()).resolves.toEqual({ status: 'awaiting_pc_approval' });
    await expect(h.decide(true)).resolves.toMatchObject({ status: 'approved', device: registered });
  });

  it('同一邀请的两个申请不能同时获批', async () => {
    const h = await pending();
    const second = await h.submit(createIdentity());
    const decisions = await Promise.allSettled([h.decide(true), h.decide(true, second.requestId)]);
    expect(decisions.filter(d => d.status === 'fulfilled')).toHaveLength(1);
    expect(decisions.find(d => d.status === 'rejected')?.reason).toMatchObject({
      code: 'INVITATION_NOT_PENDING',
    });
    expect(await h.stores.devices.list()).toHaveLength(2);
  });

  it('并发重复提交只产生一份申请，错误计数不能复活已消费邀请', async () => {
    const h = await pending();
    const other = createIdentity();
    const [a, b] = await Promise.all([h.submit(other), h.submit(other)]);
    expect(a.requestId).toBe(b.requestId);
    const [approved, invalid] = await Promise.allSettled([
      h.decide(true),
      h.submit(other, Buffer.alloc(16).toString('base64')),
    ]);
    expect(approved.status).toBe('fulfilled');
    expect(invalid.status).toBe('rejected');
    expect((await h.stores.invitations.get(h.invitationId))?.status).toBe('consumed');
    await expect(h.decide(true, a.requestId)).rejects.toMatchObject({
      code: 'INVITATION_NOT_PENDING',
    });
  });

  it('先前扫描到的待审申请不能在批准后被过期任务覆盖', async () => {
    const h = await pending();
    const stale = await h.stores.pairingRequests.listAwaiting();
    await h.decide(true);
    vi.spyOn(h.stores.pairingRequests, 'listAwaiting').mockResolvedValueOnce(stale);
    expect(await h.deps.pairingRequests.expireStaleRequests(Date.now() + 600_000)).toBe(0);
    expect((await h.stores.invitations.get(h.invitationId))?.status).toBe('consumed');
    await expect(h.poll()).resolves.toMatchObject({ status: 'approved' });
  });

  it.each(['审批', '轮询', '扫描'])('%s过期写入失败可重试，过期结果与邀请一起提交', async (path) => {
    const h = await pending();
    const invitation = await h.stores.invitations.get(h.invitationId);
    if (!invitation) throw new Error('missing invitation');
    await h.stores.invitations.update({ ...invitation, expiresAt: new Date(0).toISOString() });
    const expire = () => {
      if (path === '审批') return h.decide(true);
      if (path === '轮询') return h.poll();
      return h.deps.pairingRequests.expireStaleRequests();
    };
    vi.spyOn(MemoryPairingRequestStore.prototype, 'update')
      .mockRejectedValueOnce(new Error('expiry failure'));
    await expect(expire()).rejects.toThrow('expiry failure');
    expect((await h.stores.invitations.get(h.invitationId))?.status).toBe('pending');
    expect((await h.stores.pairingRequests.get(h.requestId))?.status).toBe('awaiting_pc_approval');
    if (path === '审批') await expect(expire()).rejects.toMatchObject({ code: 'INVITATION_EXPIRED' });
    if (path === '轮询') await expect(expire()).resolves.toMatchObject({ status: 'expired' });
    if (path === '扫描') await expect(expire()).resolves.toBe(1);
    expect((await h.stores.invitations.get(h.invitationId))?.status).toBe('expired');
    expect(await h.stores.pairingRequests.get(h.requestId)).toMatchObject({
      status: 'expired', decidedBy: null,
    });
    expect(await h.stores.devices.get(h.phone.deviceId)).toBeNull();
  });
});
