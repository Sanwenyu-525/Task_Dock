/** RevocationRegistry（§11.3）：publishRevocation + 撤销状态查询，供离线设备重连先同步（§6.3）。 */
import type { RevokeDevice } from '../schema/validation.js';
import type { Stores } from '../store/interfaces.js';
import type { RevocationRecord } from '../types.js';
import { appendAudit, auditEvent } from './audit.js';
import { DeviceRegistry } from './DeviceRegistry.js';
import { SecurityError } from './errors.js';

export interface PublishedRevocation {
  deviceId: string;
  revokedAt: string;
}

export class RevocationRegistry {
  constructor(
    private readonly stores: Stores,
    private readonly devices: DeviceRegistry,
  ) {}

  async publishRevocation(input: RevokeDevice): Promise<PublishedRevocation> {
    if (input.issuerDeviceId) {
      // 跨设备撤销：签名者必须是仍然有效的 Windows Hub，且目标设备确实由它批准配对。
      const issuer = await this.devices.verifyRequestSignature(
        input.issuerDeviceId,
        input as unknown as Record<string, unknown>,
        input.signature,
        input.timestamp,
      );
      if (issuer.deviceType !== 'windows-hub' || issuer.deviceId === input.deviceId) {
        throw new SecurityError('IDENTITY_MISMATCH');
      }
      const target = await this.stores.devices.get(input.deviceId);
      if (!target) throw new SecurityError('DEVICE_NOT_FOUND');
      const approvedByIssuer = (await this.stores.pairingRequests.listByIssuer(input.issuerDeviceId)).some(
        (request) => request.deviceId === input.deviceId && request.status === 'approved',
      );
      if (!approvedByIssuer) throw new SecurityError('IDENTITY_MISMATCH');
    } else {
      await this.devices.verifyRequestSignature(
        input.deviceId,
        input as unknown as Record<string, unknown>,
        input.signature,
        input.timestamp,
      );
    }
    const revokedAt = new Date().toISOString();
    await this.devices.revokeDevice(input.deviceId, input.reason);
    await this.stores.revocations.create({
      deviceId: input.deviceId,
      reason: input.reason,
      revokedAt,
    });
    await appendAudit(
      this.stores.audit,
      auditEvent('REVOCATION_PUBLISHED', input.deviceId, 'OK'),
    );
    return { deviceId: input.deviceId, revokedAt };
  }

  async isRevoked(deviceId: string): Promise<boolean> {
    const device = await this.stores.devices.get(deviceId);
    return Boolean(device?.revokedAt);
  }

  async listRevocations(since?: string): Promise<RevocationRecord[]> {
    return this.stores.revocations.list(since);
  }
}
