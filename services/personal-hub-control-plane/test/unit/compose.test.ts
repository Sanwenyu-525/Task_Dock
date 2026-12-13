import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('db 服务为新库只读挂载基础表与配对申请表脚本', () => {
  const compose = readFileSync('docker-compose.yml', 'utf8');
  const db = compose.split(/^  db:\s*$/m)[1].split(/^  \S/m)[0];
  const mounts = db.split(/\r?\n/).map(line => line.trim());
  for (const file of ['001_init.sql', '002_pairing_requests.sql']) {
    expect(mounts).toContain(`- ./schema/sql/${file}:/docker-entrypoint-initdb.d/${file}:ro`);
  }
});
