import type { IngestStatus } from '../../generated/prisma/enums.js';

/**
 * 批次状态机（003 data-model §1）。
 * RECEIVED → SCANNING → {REJECTED_PII | REJECTED_STORE_MISMATCH | UNREADABLE | PARSING}
 * PARSING → {SUCCEEDED | PARTIAL | FORMAT_MISMATCH | FAILED}
 * DUPLICATE、REJECTED_QUOTA 在请求线程中直接创建，不入队。
 * 系统错误重试时，处理中的批次可以从 SCANNING / PARSING 回到 SCANNING 重新开始。
 */
const ALLOWED: ReadonlyMap<IngestStatus, readonly IngestStatus[]> = new Map<IngestStatus, IngestStatus[]>([
  ['RECEIVED', ['SCANNING', 'FAILED']],
  ['SCANNING', ['SCANNING', 'REJECTED_PII', 'REJECTED_STORE_MISMATCH', 'UNREADABLE', 'PARSING', 'FAILED']],
  ['PARSING', ['SCANNING', 'SUCCEEDED', 'PARTIAL', 'FORMAT_MISMATCH', 'FAILED']],
]);

export const TERMINAL: ReadonlySet<IngestStatus> = new Set<IngestStatus>([
  'SUCCEEDED',
  'PARTIAL',
  'FORMAT_MISMATCH',
  'REJECTED_PII',
  'REJECTED_STORE_MISMATCH',
  'UNREADABLE',
  'FAILED',
  'DUPLICATE',
  'REJECTED_QUOTA',
]);

/** 成功入库、会发出 ingest.completed 的状态 */
export const SUCCESS: ReadonlySet<IngestStatus> = new Set<IngestStatus>(['SUCCEEDED', 'PARTIAL']);

export class InvalidBatchTransitionError extends Error {
  constructor(from: IngestStatus, to: IngestStatus) {
    super(`批次状态不允许从 ${from} 变为 ${to}`);
    this.name = 'InvalidBatchTransitionError';
  }
}

export function assertBatchTransition(from: IngestStatus, to: IngestStatus): void {
  if (!(ALLOWED.get(from) ?? []).includes(to)) throw new InvalidBatchTransitionError(from, to);
}
