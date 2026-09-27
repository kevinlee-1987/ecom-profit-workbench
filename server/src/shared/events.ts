import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { jobId } from './job-id.js';

/**
 * 跨功能事件分发（003 contracts/events-and-jobs.md）：任何功能都不直接往别的功能的队列里塞任务。
 * - subscribe(type, queueName, handler)：接收方在 worker 启动时登记，每个接收方有自己的队列
 * - publish(type, payload)：按下面的对照表，把事件分别投递到每个接收方的队列（fan-out），各自重试、互不影响
 */
export const EVENT_ROUTES = {
  'ingest.completed': ['profit-events', 'cost-events'],
  'cost.changed': ['profit-events'],
  'config.changed': ['profit-events'],
  'rebuild.requested': ['profit-events'],
  'store.purge': ['ingest-events', 'cost-events', 'profit-events', 'push-events'],
  'tenant.purge': ['ingest-events', 'cost-events', 'profit-events', 'push-events'],
  // 001 发出（contracts/events.md）；007 推送群消息
  'store.transferred': ['push-events'],
  'notify.requested': ['push-events'],
  'plan.changed': [],
} as const satisfies Record<string, readonly string[]>;

export type EventType = keyof typeof EVENT_ROUTES;
export type EventHandler = (payload: Record<string, unknown>, job: Job) => Promise<void>;

/** 发布端需要的最小队列接口（便于测试替换） */
export interface EventQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string }): Promise<unknown>;
}

export class EventBus {
  private readonly queues = new Map<string, EventQueue>();
  private readonly handlers = new Map<string, Map<string, EventHandler>>();

  constructor(
    private readonly connection: ConnectionOptions | null,
    private readonly queueFactory: (name: string) => EventQueue = (name) => {
      if (!this.connection) throw new Error('EventBus 没有 Redis 连接');
      return new Queue(name, { connection: this.connection });
    },
  ) {}

  private queue(name: string): EventQueue {
    let q = this.queues.get(name);
    if (!q) {
      q = this.queueFactory(name);
      this.queues.set(name, q);
    }
    return q;
  }

  /**
   * 投递事件；dedupeId 用于生成每个接收方队列中的 jobId，同一事件重复发布时不会产生重复任务。
   * @returns 投递到的队列名
   */
  async publish(type: EventType, payload: Record<string, unknown>, dedupeId: string): Promise<string[]> {
    const targets = EVENT_ROUTES[type];
    await Promise.all(targets.map((q) => this.queue(q).add(type, payload, { jobId: jobId(type, dedupeId) })));
    return [...targets];
  }

  /** 登记接收方；queueName 必须在对照表中，避免事件发出去却没人收 */
  subscribe(type: EventType, queueName: string, handler: EventHandler): void {
    if (!(EVENT_ROUTES[type] as readonly string[]).includes(queueName)) {
      throw new Error(`事件 ${type} 的接收方对照表中没有队列 ${queueName}`);
    }
    const byType = this.handlers.get(queueName) ?? new Map<string, EventHandler>();
    byType.set(type, handler);
    this.handlers.set(queueName, byType);
  }

  /** 为每个登记过的接收方队列启动一个 worker，按事件类型分发到 handler */
  startWorkers(): Worker[] {
    if (!this.connection) throw new Error('EventBus 没有 Redis 连接');
    return [...this.handlers.entries()].map(
      ([queueName, byType]) =>
        new Worker(
          queueName,
          async (job) => {
            const h = byType.get(job.name);
            if (h) await h(job.data as Record<string, unknown>, job);
          },
          { connection: this.connection as ConnectionOptions },
        ),
    );
  }
}
