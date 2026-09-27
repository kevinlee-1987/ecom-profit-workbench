import { createHash } from 'node:crypto';
import { mkdtemp, readFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { FileTooLargeError, Incoming } from '../../../src/shared/incoming.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';

const t1 = tenantScope('t1');

describe('incoming 临时区（003 research R2）', () => {
  it('流式写入并计算 sha256', async () => {
    const inc = new Incoming(await mkdtemp(join(tmpdir(), 'inc-')));
    const data = Buffer.from('订单编号,金额\nA1,10\n');
    const r = await inc.write(t1, 's1', 'b1', Readable.from([data]), 1024);
    expect(r.size).toBe(data.length);
    expect(r.sha256).toBe(createHash('sha256').update(data).digest('hex'));
    expect(await readFile(r.path)).toEqual(data);
    await inc.remove(t1, 's1', 'b1');
    expect(await inc.exists(t1, 's1', 'b1')).toBe(false);
  });

  it('超过大小上限时中止，并删除已写入的部分', async () => {
    const inc = new Incoming(await mkdtemp(join(tmpdir(), 'inc-')));
    await expect(inc.write(t1, 's1', 'b2', Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), 1000)).rejects.toBeInstanceOf(
      FileTooLargeError,
    );
    expect(await inc.exists(t1, 's1', 'b2')).toBe(false);
  });

  it('路径中的 id 不允许出现特殊字符', () => {
    const inc = new Incoming('/data/incoming');
    expect(() => inc.path(t1, '../s2', 'b')).toThrow('storeId 含有非法字符');
  });

  it('列出超过 24 小时的残留文件', async () => {
    const inc = new Incoming(await mkdtemp(join(tmpdir(), 'inc-')));
    const old = await inc.write(t1, 's1', 'old', Readable.from([Buffer.from('x')]), 10);
    await inc.write(t1, 's1', 'new', Readable.from([Buffer.from('y')]), 10);
    const past = new Date(Date.now() - 25 * 3600_000);
    await utimes(old.path, past, past);
    expect(await inc.listOlderThan(24)).toEqual([old.path]);
  });
});
