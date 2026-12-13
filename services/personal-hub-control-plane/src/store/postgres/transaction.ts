import type { Pool, PoolClient } from 'pg';

/** 配对涉及的单行写入即使被触发器跳过也必须判定为失败。 */
export function requireSingleWrite(rowCount: number | null): void {
  if (rowCount !== 1) throw new Error('EXPECTED_SINGLE_ROW_WRITE');
}

export async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      discard = true;
      throw new AggregateError([error, rollbackError], 'PAIRING_ROLLBACK_FAILED');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
