/** 仅注入连接生命周期故障。真实 SQL、跨连接锁与重启由独立 PostgreSQL 专项验证。 */
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createPostgresStores } from '../../src/store/postgres/PostgresStores.js';

function connection(failures: string[] = []) {
  const query = vi.fn(async (sql: string) => {
    if (failures.includes(sql)) throw new Error(sql);
    return { rows: [], rowCount: 0 };
  });
  const release = vi.fn();
  const pool = { connect: async () => ({ query, release }), query: vi.fn() };
  const stores = createPostgresStores(pool as unknown as Pool);
  return { stores, query, release, pool };
}

describe('配对事务的连接生命周期', () => {
  it('事务内所有读取使用同一连接和行锁，提交后只归还一次', async () => {
    const { stores, query, release, pool } = connection();
    const result = await stores.withPairingTransaction(async (tx) => {
      await tx.pairingRequests.get('request');
      await tx.invitations.get('invite');
      await tx.devices.get('device');
      return 'committed';
    });
    expect(result).toBe('committed');
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      expect.stringMatching(/ph_pairing_requests .*FOR UPDATE$/),
      expect.stringMatching(/pairing_invitations .*FOR UPDATE$/),
      expect.stringMatching(/devices .*FOR UPDATE$/),
      'COMMIT',
    ]);
    expect(pool.query).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(false);
  });

  it.each(['BEGIN', 'COMMIT'])('%s 失败时回滚、归还连接并保留异常', async (phase) => {
    const { stores, query, release } = connection([phase]);
    await expect(stores.withPairingTransaction(async () => 'unused')).rejects.toThrow(phase);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(false);
  });

  it('写入零行时不能提交，回滚失败时丢弃连接并保留两个错误', async () => {
    const { stores, query, release } = connection(['ROLLBACK']);
    const result = stores.withPairingTransaction((tx) => tx.audit.append({
      eventType: 'PAIRING_APPROVED',
      deviceId: 'redacted',
      resultCode: 'OK',
      timestamp: new Date().toISOString(),
    }));
    await expect(result).rejects.toMatchObject({
      errors: [new Error('EXPECTED_SINGLE_ROW_WRITE'), new Error('ROLLBACK')],
    });
    expect(query).not.toHaveBeenCalledWith('COMMIT');
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });
});
