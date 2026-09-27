import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../../../src/shared/db.js';
import type { EventType } from '../../../src/shared/events.js';
import { backoffMs, publishPending, writeEvent } from '../../../src/shared/outbox.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';

const db = createDb();
afterAll(() => db.$disconnect());

const mine = (tenantId: string) => db.outboxEvent.findMany({ where: { tenantId } });

describe('共享 outbox（004 T004）', () => {
  it('事件和业务数据在同一个事务里：事务回滚时事件也不存在', async () => {
    const tenantId = `t${randomUUID().replaceAll('-', '')}`;
    await expect(
      db.$transaction(async (tx) => {
        await writeEvent(tx, tenantScope(tenantId), 'cost.changed', { keys: [], effectiveFrom: '2026-09-01' });
        throw new Error('业务写入失败');
      }),
    ).rejects.toThrow('业务写入失败');
    expect(await mine(tenantId)).toEqual([]);
  });

  it('提交后发布：payload 带 tenantId、事件 id 作为 dedupeId；发布失败按退避重试，成功后不再重复发', async () => {
    const tenantId = `t${randomUUID().replaceAll('-', '')}`;
    const id = await db.$transaction((tx) => writeEvent(tx, tenantScope(tenantId), 'cost.changed', { keys: [], effectiveFrom: '2026-09-01' }));
    const sent: Array<{ type: EventType; payload: Record<string, unknown>; dedupeId: string }> = [];
    let fail = true;
    const bus = {
      publish: async (type: EventType, payload: Record<string, unknown>, dedupeId: string) => {
        if (payload['tenantId'] === tenantId && fail) throw new Error('队列不可用');
        if (payload['tenantId'] === tenantId) sent.push({ type, payload, dedupeId });
        return [];
      },
    };

    // 测试库里还有其他测试留下的待发事件：每次都发到没有可发的为止
    const drain = async (at: Date) => {
      while ((await publishPending(db, bus, at)) > 0);
    };
    const now = new Date();
    await drain(now);
    let [row] = await mine(tenantId);
    expect(row).toMatchObject({ attempts: 1, emittedAt: null });
    expect(row?.nextAttemptAt.getTime()).toBe(now.getTime() + backoffMs(1));

    fail = false;
    await drain(now); // 还没到重试时间
    expect(sent).toEqual([]);
    await drain(new Date(now.getTime() + backoffMs(1)));
    expect(sent).toEqual([{ type: 'cost.changed', payload: { keys: [], effectiveFrom: '2026-09-01', tenantId }, dedupeId: id }]);
    [row] = await mine(tenantId);
    expect(row?.emittedAt).not.toBeNull();

    await drain(new Date(now.getTime() + 60 * 60_000));
    expect(sent).toHaveLength(1);
  });
});
