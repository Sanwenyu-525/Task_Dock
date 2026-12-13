/** 配对申请的终态变更。先锁申请，再锁邀请，让同一邀请下的不同申请也互斥。 */
import { appendAudit, auditEvent } from '../core/audit.js';
import { SecurityError } from '../core/errors.js';
import type { PairingDecide } from '../schema/validation.js';
import type { PairingTransaction, Stores } from '../store/interfaces.js';
import type {
  DeviceRecord,
  PairingInvitationRecord,
  PairingRequestRecord,
  PairingRequestStatus,
} from '../types.js';
import type { PairingInvitationStore } from './PairingInvitationStore.js';

export interface PairingDecisionResult {
  status: Extract<PairingRequestStatus, 'approved' | 'rejected'>;
  device?: DeviceRecord;
  pairedCapabilities?: readonly ['DEVICE_PAIRED', 'HUB_DISCOVERY'];
}

export async function decidePairing(
  tx: PairingTransaction,
  invitations: PairingInvitationStore,
  input: PairingDecide,
): Promise<PairingDecisionResult | SecurityError> {
  const request = await tx.pairingRequests.get(input.requestId);
  if (!request) throw new SecurityError('REQUEST_NOT_FOUND');
  if (request.issuerDeviceId !== input.issuerDeviceId) {
    await appendAudit(
      tx.audit,
      auditEvent('PAIRING_DECIDE', input.issuerDeviceId, 'IDENTITY_MISMATCH'),
    );
    return new SecurityError('IDENTITY_MISMATCH');
  }
  if (request.status !== 'awaiting_pc_approval') {
    throw new SecurityError('INVITATION_NOT_PENDING');
  }

  const invitation = await tx.invitations.get(request.invitationId);
  if (!invitation) throw new SecurityError('INVALID_INVITATION');
  if (invitation.issuerDeviceId !== input.issuerDeviceId) {
    throw new SecurityError('IDENTITY_MISMATCH');
  }
  if (invitation.status !== 'pending') {
    throw new SecurityError('INVITATION_NOT_PENDING');
  }
  const now = Date.now();
  if (Date.parse(invitation.expiresAt) <= now) {
    await markExpired(tx, request, invitation, now, true);
    return new SecurityError('INVITATION_EXPIRED');
  }

  const decidedAt = new Date(now).toISOString();
  const consumed = input.approved
    ? await invitations.consumeInvitation(tx, request, invitation, decidedAt)
    : null;
  if (!consumed) await tx.invitations.update({ ...invitation, status: 'revoked' });
  const status = consumed ? 'approved' : 'rejected';
  await tx.pairingRequests.update({ ...request, status, decidedAt, decidedBy: input.issuerDeviceId });
  const event = consumed ? 'PAIRING_APPROVED' : 'PAIRING_REJECTED';
  await appendAudit(tx.audit, auditEvent(event, request.deviceId, 'OK', { result: status }));
  return consumed
    ? { status, device: consumed.device, pairedCapabilities: consumed.pairedCapabilities }
    : { status };
}

/** 列表扫描和手机轮询可能读到审批前的旧快照，必须在锁内复核。 */
export function expireIfStale(stores: Stores, requestId: string, nowMs: number, audit: boolean) {
  return stores.withPairingTransaction(async (tx) => {
    const request = await tx.pairingRequests.get(requestId);
    if (!request) throw new SecurityError('REQUEST_NOT_FOUND');
    if (request.status !== 'awaiting_pc_approval') return { request, changed: false };
    const invitation = await tx.invitations.get(request.invitationId);
    if (invitation && Date.parse(invitation.expiresAt) > nowMs) {
      return { request, changed: false };
    }
    const expired = await markExpired(tx, request, invitation, nowMs, audit);
    return { request: expired, changed: true };
  });
}

async function markExpired(
  tx: PairingTransaction,
  request: PairingRequestRecord,
  invitation: PairingInvitationRecord | null,
  nowMs: number,
  audit: boolean,
): Promise<PairingRequestRecord> {
  if (invitation?.status === 'pending') {
    await tx.invitations.update({ ...invitation, status: 'expired' });
  }
  const expired: PairingRequestRecord = {
    ...request,
    status: 'expired',
    decidedAt: new Date(nowMs).toISOString(),
    decidedBy: null,
  };
  await tx.pairingRequests.update(expired);
  if (audit) {
    await appendAudit(
      tx.audit,
      auditEvent('PAIRING_ATTEMPT', request.deviceId, 'INVITATION_EXPIRED'),
    );
  }
  return expired;
}
