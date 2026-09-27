import type { IngestKind } from '../generated/prisma/enums.js';
import type { AlertDetails } from '../shared/alert.js';
import type { Tx } from '../shared/db.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import type { ReportSpec } from './core/types.js';

/**
 * 报表规格与写入器的注册表（003 T024）。引擎按 kind / subKind 查找，不按平台写 if-else（宪章原则 V）。
 * 拼多多各类报表的 ReportSpec 在 M0 确认列名后由 adapters/pdd/reports/* 注册（宪章 2.0.0 原则 VI）。
 */
export interface WriterContext {
  batchId: string;
  storeId: string;
  platform: string;
  exportedAt: Date;
  ruleVersion: string;
}

/** 写入器发现的问题，由处理任务在事务提交后统一告警（写入器在事务里，不直接访问 Redis） */
export interface WriterWarning {
  code: 'UNRECOGNIZED_ENUM';
  details: AlertDetails;
}

/** 写入器：在入库事务中写入标准化的行，返回实际发生变化的 bizDate（用于事件的日期范围，FR-018） */
export type Writer = (
  tx: Tx,
  scope: TenantScope,
  ctx: WriterContext,
  rows: readonly unknown[],
) => Promise<{ changedDates: string[]; warnings?: WriterWarning[] }>;

export class ReportRegistry {
  private readonly specs = new Map<string, ReportSpec<unknown>>();
  private readonly writers = new Map<IngestKind, Writer>();

  private static key(kind: IngestKind, subKind?: string | null): string {
    return `${kind}:${subKind ?? ''}`;
  }

  registerSpec<Row>(spec: ReportSpec<Row>): void {
    this.specs.set(ReportRegistry.key(spec.kind, spec.subKind), spec as ReportSpec<unknown>);
  }

  spec(kind: IngestKind, subKind?: string | null): ReportSpec<unknown> | null {
    return this.specs.get(ReportRegistry.key(kind, subKind)) ?? null;
  }

  registerWriter(kind: IngestKind, w: Writer): void {
    this.writers.set(kind, w);
  }

  writer(kind: IngestKind): Writer | null {
    return this.writers.get(kind) ?? null;
  }
}
