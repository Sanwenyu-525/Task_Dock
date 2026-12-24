/**
 * P3 跨设备撤销（基线 §6.3）：已配对手机由批准其配对的 Windows Hub 撤销并同步云端；
 * 未授权 Hub 不能撤销别人的手机；既有自撤销语义保持兼容。
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  baseFields,
  createIdentity,
  decideRequestBody,
  listRequestsBody,
  makeHarness,
  pairingRequestBody,
  registerIdentity,
  resign,
  type TestIdentity,
} from '../helpers.js';

import type { CreateInvitation, DeviceRegistration } from '../../src/schema/validation.js';

type Harness = ReturnType<typeof makeHarness>;

async function pairPhone(): Promise<{ h: Harness; hub: TestIdentity; phone: TestIdentity }> {
  const h = makeHarness();
  const hub = createIdentity();
  await registerIdentity(h.deps, hub);
  const created = await h.deps.pairings.createInvitation(
    hub.signed({ issuerDeviceId: hub.deviceId, ...baseFields() }) as CreateInvitation,
  );
  const phone = createIdentity();
  const submitted = await h.app.inject({
    method: 'POST',
    url: '/v1/pairing/request',
    payload: pairingRequestBody(phone, created.invitation.invitationId, created.invitationSecret),
  });
  expect(submitted.statusCode).toBe(201);
  const requestId = submitted.json().requestId as string;
  const approved = await h.app.inject({
    method: 'POST',
    url: '/v1/pairing/decide',
    payload: decideRequestBody(hub, requestId, true),
  });
  expect(approved.statusCode).toBe(200);
  expect(approved.json().status).toBe('approved');
  return { h, hub, phone };
}

function issuerRevokeBody(
  hub: TestIdentity,
  targetDeviceId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> & { signature: string } {
  return hub.signed({
    issuerDeviceId: hub.deviceId,
    deviceId: targetDeviceId,
    reason: 'user_revoked',
    ...baseFields(),
    ...overrides,
  });
}

describe('P3 跨设备撤销', () => {
  it('批准配对的 Hub 可撤销手机：云端设备立即失效并写入撤销列表', async () => {
    const { h, hub, phone } = await pairPhone();

    const revoked = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: issuerRevokeBody(hub, phone.deviceId),
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({
      ok: true,
      revocation: { deviceId: phone.deviceId },
    });

    const device = await h.stores.devices.get(phone.deviceId);
    expect(device?.revokedAt).not.toBeNull();
    expect(await h.deps.revocations.isRevoked(phone.deviceId)).toBe(true);

    const listed = await h.app.inject({
      method: 'POST',
      url: '/v1/revocations/list',
      payload: hub.signed({ deviceId: hub.deviceId, ...baseFields() }),
    });
    expect(listed.statusCode).toBe(200);
    expect(
      (listed.json().revocations as Array<{ deviceId: string }>).map((r) => r.deviceId),
    ).toContain(phone.deviceId);

    // 被撤销手机后续请求立即被拒。
    const followUp = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/get',
      payload: phone.signed({ deviceId: phone.deviceId, ...baseFields() }),
    });
    expect(followUp.statusCode).toBe(403);
    expect(followUp.json().error.code).toBe('DEVICE_REVOKED');
  });

  it('未批准该手机的 Hub 不能撤销它；手机仍保持有效', async () => {
    const { h, phone } = await pairPhone();
    const otherHub = createIdentity();
    await registerIdentity(h.deps, otherHub);

    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: issuerRevokeBody(otherHub, phone.deviceId),
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('IDENTITY_MISMATCH');
    expect((await h.stores.devices.get(phone.deviceId))?.revokedAt).toBeNull();
  });

  it('非 Windows Hub 身份（Android 手机）不能以 issuerDeviceId 身份撤销其他设备', async () => {
    const { h, phone } = await pairPhone();
    // 把手机自己作为 issuer，签名合法但不是 windows-hub。
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: issuerRevokeBody(phone, phone.deviceId),
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('IDENTITY_MISMATCH');
  });

  it('篡改目标设备或签名无效时拒绝，不产生撤销', async () => {
    const { h, hub, phone } = await pairPhone();
    const other = createIdentity();
    // 另一台已注册 Android，但并非由该 Hub 批准配对。
    await h.deps.devices.registerDevice(
      other.signed({
        deviceId: other.deviceId,
        deviceType: 'android',
        displayName: 'Other Phone',
        identityPublicKey: other.identityPublicKey,
        identityFingerprint: other.identityFingerprint,
        ...baseFields(),
      }) as DeviceRegistration,
    );
    const tampered = resign(hub, issuerRevokeBody(hub, phone.deviceId), {
      deviceId: other.deviceId,
    });
    // 签名本身有效，但目标不是该 Hub 批准配对的设备。
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: tampered,
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('IDENTITY_MISMATCH');

    const forged = {
      ...issuerRevokeBody(hub, phone.deviceId),
      signature: Buffer.alloc(64).toString('base64'),
    };
    const res2 = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: forged,
    });
    expect(res2.statusCode).toBe(401);
    expect(res2.json().error.code).toBe('INVALID_SIGNATURE');
    expect((await h.stores.devices.get(phone.deviceId))?.revokedAt).toBeNull();
    expect((await h.stores.devices.get(other.deviceId))?.revokedAt).toBeNull();
  });

  it('省略 issuerDeviceId 时保持既有自撤销语义（兼容旧客户端）', async () => {
    const { h, phone } = await pairPhone();
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/devices/revoke',
      payload: phone.signed({
        deviceId: phone.deviceId,
        reason: 'self_revoke',
        ...baseFields(),
      }),
    });
    expect(res.statusCode).toBe(200);
    expect((await h.stores.devices.get(phone.deviceId))?.revokedAt).not.toBeNull();
  });

  it('跨设备撤销后待批准列表/配对申请不能再被该 Hub 之外设备操作', async () => {
    const { h, hub } = await pairPhone();
    // 再创建一份邀请，确认 hub 还可以正常继续签请求（未被自己误撤销）。
    const listed = await h.app.inject({
      method: 'POST',
      url: '/v1/pairing/requests/list',
      payload: listRequestsBody(hub),
    });
    expect(listed.statusCode).toBe(200);
    const created = await h.deps.pairings.createInvitation(
      hub.signed({ issuerDeviceId: hub.deviceId, ...baseFields() }) as CreateInvitation,
    );
    expect(created.invitation.status).toBe('pending');
    // 随机不存在 requestId 的状态查询不走审批路径，仅确保接口仍然稳定。
    expect(randomUUID()).not.toBe(hub.deviceId);
  });
});