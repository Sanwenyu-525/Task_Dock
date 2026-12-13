/**
 * 指定 TASKDOCK_TEST_PG_BIN（含 initdb、pg_ctl、postgres 的绝对目录）才运行。
 * 只使用本次新建的集群和随机凭据，不接受现有连接串或已有数据目录。
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, createDeps } from '../../src/app.js';
import { testConfig } from '../../src/config.js';
import { redactDeviceId } from '../../src/core/audit.js';
import type { CreatedInvitation } from '../../src/gateway/PairingInvitationStore.js';
import type { SubmittedPairingRequest } from '../../src/gateway/PairingRequestStore.js';
import { createPostgresStores } from '../../src/store/postgres/PostgresStores.js';
import {
  baseFields, createIdentity, decideRequestBody, listRequestsBody,
  pairingRequestBody, pairingStatusBody, registerIdentity,
} from '../helpers.js';

const bin = process.env.TASKDOCK_TEST_PG_BIN;
const host = '127.0.0.1';
const init = readFileSync(new URL('../../schema/sql/001_init.sql', import.meta.url), 'utf8');
const migrate = readFileSync(new URL('../../schema/sql/002_pairing_requests.sql', import.meta.url), 'utf8');

async function freePort() {
  const socket = createServer().listen(0, host);
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (!address || typeof address === 'string') throw new Error('未分配本地端口');
  return address.port;
}

describe.skipIf(!bin)('真实 PostgreSQL 配对审批（需 TASKDOCK_TEST_PG_BIN）', () => {
  let scratch: string;
  let root: string;
  let data: string;
  let port: number;
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  let origin: string;
  const user = 'hub_' + randomBytes(8).toString('hex');
  const password = randomBytes(32).toString('hex');

  function run(command: 'initdb' | 'pg_ctl', ...args: string[]) {
    if (!bin || !isAbsolute(bin)) throw new Error('需要 PostgreSQL bin 绝对路径');
    const env = Object.fromEntries(Object.entries(process.env).filter(
      ([name]) => !/^(PG|DATABASE_URL$)/i.test(name),
    ));
    // Windows 启动的 postmaster 会继承管道，pg_ctl 退出后读端仍收不到 EOF。
    execFileSync(join(bin, command), ['-D', data, ...args], {
      env, windowsHide: true, timeout: 30_000, stdio: command === 'pg_ctl' ? 'ignore' : 'pipe',
    });
  }

  function connect(database: string) {
    return new Pool({
      host, port, user, password, database, ssl: false, connectionTimeoutMillis: 5_000,
      options: '-c statement_timeout=10000',
    });
  }

  async function open(first = false) {
    run('pg_ctl', '-w', '-t', '20', '-l', join(root, 'server.log'), 'start');
    const admin = connect('postgres');
    try {
      const { rows: [info] } = await admin.query(
        'SELECT current_setting(\'data_directory\') AS dir, current_user AS name, version() AS version',
      );
      expect(realpathSync(info.dir)).toBe(realpathSync(data));
      expect(info.name).toBe(user);
      if (first) {
        console.info(info.version, 'PG', host, port);
        await admin.query('CREATE DATABASE pairing');
        await admin.query('CREATE DATABASE legacy');
      }
    } finally {
      await admin.end();
    }
    pool = connect('pairing');
    if (first) {
      await pool.query(init);
      await pool.query(migrate);
    }
    app = createApp(createDeps(testConfig(), createPostgresStores(pool)));
    origin = await app.listen({ host, port: 0 });
  }

  async function close() {
    try {
      await app?.close();
      await pool?.end();
    } finally {
      if (data && existsSync(join(data, 'postmaster.pid'))) {
        run('pg_ctl', '-m', 'fast', '-w', '-t', '20', 'stop');
      }
    }
  }

  beforeAll(async () => {
    scratch = realpathSync(process.env.TASKDOCK_TEST_PG_TMP || tmpdir());
    root = mkdtempSync(join(scratch, 'pairing-pg-'));
    data = join(root, 'data');
    port = await freePort();
    const pw = join(root, 'init.pw');
    writeFileSync(pw, password + '\n', { mode: 0o600 });
    try {
      run('initdb', '-U', user, '--auth=scram-sha-256', '--pwfile=' + pw, '-E', 'UTF8', '--locale=C');
    } finally {
      unlinkSync(pw);
    }
    appendFileSync(join(data, 'postgresql.conf'),
      `\nlisten_addresses='${host}'\nport=${port}\nunix_socket_directories=''\nshared_buffers='16MB'\n`);
    await open(true);
  }, 60_000);

  afterAll(async () => {
    await close();
    if (root && dirname(realpathSync(root)) === scratch && !existsSync(join(data, 'postmaster.pid'))) {
      rmSync(root, { recursive: true });
    }
  }, 30_000);

  function send(path: string, payload: object, server = origin) {
    return fetch(server + '/v1/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(12_000),
    });
  }

  async function read<T = unknown>(response: Promise<Response>, status = 200) {
    const result = await response;
    expect(result.status).toBe(status);
    return await result.json() as T;
  }

  async function pending() {
    const hub = createIdentity();
    await read(send('devices/register', hub.signed({
      deviceId: hub.deviceId, deviceType: 'windows-hub', displayName: 'Test Hub',
      identityPublicKey: hub.identityPublicKey, identityFingerprint: hub.identityFingerprint,
      ...baseFields(),
    })), 201);
    const { invitation: { invitationId }, invitationSecret } = await read<CreatedInvitation>(
      send('invitations/create', hub.signed({ issuerDeviceId: hub.deviceId, ...baseFields() })), 201,
    );
    const request = (phone: ReturnType<typeof createIdentity>) =>
      send('pairing/request', pairingRequestBody(phone, invitationId, invitationSecret));
    async function submit(phone = createIdentity()) {
      const submitted = await read<SubmittedPairingRequest>(request(phone), 201);
      expect(submitted.status).toBe('awaiting_pc_approval');
      return { hub, phone, invitationId, requestId: submitted.requestId };
    }
    return { ...await submit(), submit, request };
  }

  type Pair = Omit<Awaited<ReturnType<typeof pending>>, 'submit' | 'request'>;
  const decide = (p: Pair, approve: boolean) =>
    send('pairing/decide', decideRequestBody(p.hub, p.requestId, approve));
  const list = (p: Pair) => read(send('pairing/requests/list', listRequestsBody(p.hub)));
  const poll = (p: Pair) => read(send('pairing/status', pairingStatusBody(p.phone, p.requestId)));

  async function checkState(p: Pair, expected: 'approved' | 'rejected' | 'pending') {
    const stores = createPostgresStores(pool);
    const approved = expected === 'approved';
    const waiting = expected === 'pending';
    expect(await stores.pairingRequests.get(p.requestId)).toMatchObject({
      status: waiting ? 'awaiting_pc_approval' : expected,
      decidedAt: waiting ? null : expect.any(String),
      decidedBy: waiting ? null : p.hub.deviceId,
    });
    expect(await stores.invitations.get(p.invitationId)).toMatchObject({
      status: approved ? 'consumed' : waiting ? 'pending' : 'revoked',
      consumedAt: approved ? expect.any(String) : null,
    });
    const device = await stores.devices.get(p.phone.deviceId);
    if (approved) expect(device).toMatchObject({ identityPublicKey: p.phone.identityPublicKey });
    else expect(device).toBeNull();
    const audit = (await stores.audit.list())
      .filter(event => event.deviceId === redactDeviceId(p.phone.deviceId) && event.resultCode === 'OK')
      .map(event => event.eventType)
      .filter(event => ['PAIRING_CONSUMED', 'PAIRING_APPROVED', 'PAIRING_REJECTED'].includes(event));
    expect(audit.sort()).toEqual(approved
      ? ['PAIRING_APPROVED', 'PAIRING_CONSUMED'] : waiting ? [] : ['PAIRING_REJECTED']);
  }

  it('001 旧库已有设备和邀请，增量 002 补齐后提交申请，重复迁移保留原有数据和索引', async () => {
    const legacy = connect('legacy');
    try {
      await legacy.query(init);
      const stores = createPostgresStores(legacy);
      const deps = createDeps(testConfig(), stores);
      const hub = createIdentity();
      await registerIdentity(deps, hub);
      const created = await deps.pairings.createInvitation(
        hub.signed({ issuerDeviceId: hub.deviceId, ...baseFields() }),
      );
      expect((await legacy.query("SELECT to_regclass('ph_pairing_requests') AS name")).rows[0].name)
        .toBeNull();
      await legacy.query(migrate);
      const { invitationId } = created.invitation;
      const phone = createIdentity();
      const input = pairingRequestBody(phone, invitationId, created.invitationSecret);
      const oldApp = createApp(deps);
      try {
        const oldOrigin = await oldApp.listen({ host, port: 0 });
        const result = await read<SubmittedPairingRequest>(send('pairing/request', input, oldOrigin), 201);
        await legacy.query(migrate);
        expect(await stores.pairingRequests.get(result.requestId)).toMatchObject({
          status: 'awaiting_pc_approval', invitationId, deviceId: phone.deviceId,
        });
      } finally {
        await oldApp.close();
      }
      expect(await stores.devices.get(hub.deviceId)).toMatchObject({ deviceId: hub.deviceId });
      expect(await stores.invitations.get(invitationId)).toMatchObject({ status: 'pending' });
      const indexes = await legacy.query(
        "SELECT indexname FROM pg_indexes WHERE tablename='ph_pairing_requests'",
      );
      expect(indexes.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([
        'idx_pairing_requests_issuer_status', 'idx_pairing_requests_device_status',
        'idx_pairing_requests_invitation',
      ]));
    } finally {
      await legacy.end();
    }
  });

  it('空库 001+002，重复申请、列出、批准、拒绝、重复决定，重启数据库和 HTTP 后回读', async () => {
    const yes = await pending();
    const no = await pending();
    expect((await yes.submit(yes.phone)).requestId).toBe(yes.requestId);
    await checkState(yes, 'pending');
    await close();
    await open();
    for (const p of [yes, no]) {
      expect(await list(p)).toMatchObject({ requests: [{ requestId: p.requestId }] });
      expect(await poll(p)).toMatchObject({ status: 'awaiting_pc_approval' });
    }
    expect(await read(decide(yes, true))).toMatchObject({
      status: 'approved', pairedCapabilities: ['DEVICE_PAIRED', 'HUB_DISCOVERY'],
    });
    expect(await read(decide(no, false))).toEqual({ ok: true, status: 'rejected' });
    await pool.query(init);
    await pool.query(migrate);
    await close();
    await open();
    expect(await poll(yes)).toMatchObject({
      status: 'approved', peer: { identityFingerprint: yes.hub.identityFingerprint },
    });
    expect(await poll(no)).toEqual({ ok: true, status: 'rejected' });
    for (const p of [yes, no]) {
      expect(await list(p)).toMatchObject({ requests: [] });
      expect(await read(decide(p, p === yes), 409))
        .toMatchObject({ error: { code: 'INVITATION_NOT_PENDING' } });
      await checkState(p, p === yes ? 'approved' : 'rejected');
    }
  }, 60_000);

  it('审批遇到过期邀请时先持久化过期状态，再返回 410', async () => {
    const p = await pending();
    await pool.query(`UPDATE pairing_invitations SET expires_at = now() - interval '1 second'
      WHERE invitation_id = $1`, [p.invitationId]);
    expect(await read(decide(p, true), 410)).toMatchObject({ error: { code: 'INVITATION_EXPIRED' } });
    const stores = createPostgresStores(pool);
    expect(await stores.invitations.get(p.invitationId)).toMatchObject({ status: 'expired' });
    expect(await stores.pairingRequests.get(p.requestId)).toMatchObject({
      status: 'expired', decidedAt: expect.any(String), decidedBy: null,
    });
    expect(await stores.devices.get(p.phone.deviceId)).toBeNull();
    expect(await poll(p)).toMatchObject({ status: 'expired' });
  });

  // 所有目标来自下方固定表。RETURN NULL 模拟 SQL 未报错但写入零行。
  async function withWriteFailure(
    table: string, op: 'INSERT' | 'UPDATE', event: string, mode: string, action: () => Promise<Response>,
  ) {
    const condition = event ? `WHEN (NEW.event_type = '${event}')` : '';
    const fault = mode === '零行' ? 'RETURN NULL' : "RAISE EXCEPTION 'injected pairing write failure'";
    await pool.query(`
      CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ${fault}; END $$;
      CREATE TRIGGER fail_write BEFORE ${op} ON ${table}
        FOR EACH ROW ${condition} EXECUTE FUNCTION fail_write();`);
    try {
      expect(await read(action(), 500)).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    } finally {
      await pool.query(`DROP TRIGGER fail_write ON ${table}; DROP FUNCTION fail_write();`);
    }
  }

  it.each([
    ['ph_pairing_requests', '', '零行'],
    ['audit_metadata', 'PAIRING_REQUESTED', '异常'],
  ])('新申请 %s %s 写入%s时不留申请或成功审计，重试只提交一次', async (table, event, mode) => {
    const p = await pending();
    const phone = createIdentity();
    await withWriteFailure(table, 'INSERT', event, mode, () => p.request(phone));
    const stores = createPostgresStores(pool);
    expect(await stores.pairingRequests.findByDeviceAndInvitation(p.invitationId, phone.deviceId))
      .toBeNull();
    expect((await stores.audit.list()).filter(e => e.deviceId === redactDeviceId(phone.deviceId)))
      .toHaveLength(0);
    await checkState(await p.submit(phone), 'pending');
    expect((await stores.pairingRequests.listByIssuer(p.hub.deviceId))
      .filter(r => r.deviceId === phone.deviceId)).toHaveLength(1);
  });

  const writes = [
    [true, 'pairing_invitations', ''],
    [true, 'devices', ''],
    [true, 'audit_metadata', 'PAIRING_CONSUMED'],
    [true, 'ph_pairing_requests', ''],
    [true, 'audit_metadata', 'PAIRING_APPROVED'],
    [false, 'ph_pairing_requests', ''],
    [false, 'pairing_invitations', ''],
    [false, 'audit_metadata', 'PAIRING_REJECTED'],
  ] as const;
  it.each(writes.flatMap(([approve, table, event]) =>
    ['异常', '零行'].map(mode => ({ approve, table, event, mode })),
  ))('批准=$approve，$table $event 写入$mode回滚，重新签名可重试', async ({ approve, table, event, mode }) => {
    const p = await pending();
    const op = ['devices', 'audit_metadata'].includes(table) ? 'INSERT' : 'UPDATE';
    await withWriteFailure(table, op, event, mode, () => decide(p, approve));
    await checkState(p, 'pending');
    expect(await list(p)).toMatchObject({ requests: [{ requestId: p.requestId }] });
    await read(decide(p, approve));
    await checkState(p, approve ? 'approved' : 'rejected');
  });

  // 用第三条连接阻塞写入，确保两个 HTTP 请求实际同时进入数据库。
  async function overlap<T>(invitationId: string | null, action: () => Promise<T>) {
    const lock = await pool.connect();
    let result: Promise<T>;
    try {
      await lock.query('BEGIN');
      if (invitationId) {
        await lock.query('SELECT 1 FROM pairing_invitations WHERE invitation_id=$1 FOR UPDATE',
          [invitationId]);
      } else {
        await lock.query('LOCK TABLE ph_pairing_requests IN SHARE MODE');
      }
      result = action();
      await vi.waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
        );
        expect(rows[0].waiting).toBe(2);
      }, { timeout: 5_000 });
    } finally {
      try {
        await lock.query('ROLLBACK');
      } finally {
        lock.release();
      }
    }
    return result;
  }

  it('同一手机并发提交只返回同一个待审申请', async () => {
    const p = await pending();
    const phone = createIdentity();
    const [a, b] = await overlap(null, () => Promise.all([p.submit(phone), p.submit(phone)]));
    expect(a.requestId).toBe(b.requestId);
    const rows = await createPostgresStores(pool).pairingRequests.listByIssuer(p.hub.deviceId);
    expect(rows.filter(r => r.deviceId === phone.deviceId)).toHaveLength(1);
  }, 15_000);

  it.each([false, true])('两个决定并发等待同一邀请（不同申请=%s），只能提交一次', async different => {
    const first = await pending();
    const second = different ? await first.submit() : first;
    const responses = await overlap(first.invitationId,
      () => Promise.all([decide(first, true), decide(second, different)]));
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const index = responses[0].ok ? 0 : 1;
    expect(await responses[1 - index].json()).toMatchObject({ error: { code: 'INVITATION_NOT_PENDING' } });
    const winner = index === 0 ? first : second;
    await checkState(winner, index === 0 || different ? 'approved' : 'rejected');
    if (different) {
      const loser = index === 0 ? second : first;
      expect(await createPostgresStores(pool).devices.get(loser.phone.deviceId)).toBeNull();
    }
  }, 15_000);
});
