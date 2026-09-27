import { describe, expect, it } from 'vitest';
import { EVENT_ROUTES, EventBus, type EventQueue } from '../../../src/shared/events.js';

function fakeBus() {
  const added: Array<{ queue: string; name: string; jobId: string }> = [];
  const bus = new EventBus(null, (queue): EventQueue => ({
    add: async (name, _data, opts) => {
      added.push({ queue, name, jobId: opts.jobId });
    },
  }));
  return { bus, added };
}

describe('事件分发（003 contracts/events-and-jobs.md）', () => {
  it('一个事件投递给对照表中的所有接收方', async () => {
    const { bus, added } = fakeBus();
    const targets = await bus.publish('ingest.completed', { tenantId: 't1' }, 'b1');
    expect(targets.sort()).toEqual(['cost-events', 'profit-events']);
    expect(added).toEqual(
      expect.arrayContaining([
        { queue: 'profit-events', name: 'ingest.completed', jobId: 'ingest.completed|b1' },
        { queue: 'cost-events', name: 'ingest.completed', jobId: 'ingest.completed|b1' },
      ]),
    );
  });

  it('对照表：ingest.completed → 005、004；cost.changed / config.changed / rebuild.requested → 005', () => {
    expect([...EVENT_ROUTES['ingest.completed']].sort()).toEqual(['cost-events', 'profit-events']);
    expect(EVENT_ROUTES['cost.changed']).toEqual(['profit-events']);
    expect(EVENT_ROUTES['config.changed']).toEqual(['profit-events']);
    expect(EVENT_ROUTES['rebuild.requested']).toEqual(['profit-events']);
  });

  it('订阅对照表以外的队列会报错', () => {
    const { bus } = fakeBus();
    expect(() => bus.subscribe('cost.changed', 'ingest-events', async () => {})).toThrow('接收方对照表中没有');
    expect(() => bus.subscribe('ingest.completed', 'profit-events', async () => {})).not.toThrow();
  });
});
