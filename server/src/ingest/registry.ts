import type { IngestKind } from '../generated/prisma/enums.js';
import type { AlertDetails } from '../shared/alert.js';
import type { Tx } from '../shared/db.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import type { ReportSpec } from './core/types.js';

/**
 * 报表规格与写入器的注册表（003 T024）。引擎按 平台 / 类别 / 子类 查找，不按平台写 if-else（宪章原则 V）。
 * 同一平台下不同店铺类型的报表格式不同时，可以按店铺类型注册覆盖规格；查找时先带店铺类型、再不带（009 research R3）。
 * 各平台的 ReportSpec 在 M0 确认列名后由 adapters/{平台}/reports/* 注册（宪章原则 VI）。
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

  private static key(platform: string, shopType: string | null | undefined, kind: IngestKind, subKind?: string | null): string {
    return `${platform}:${shopType ?? ''}:${kind}:${subKind ?? ''}`;
  }

  /** 注册规格；shopType 只在这个平台的某种店铺类型格式不同时才传 */
  registerSpec<Row>(spec: ReportSpec<Row>, shopType?: string): void {
    this.specs.set(ReportRegistry.key(spec.platform, shopType, spec.kind, spec.subKind), spec as ReportSpec<unknown>);
  }

  spec(platform: string, kind: IngestKind, subKind?: string | null, shopType?: string | null): ReportSpec<unknown> | null {
    return (
      (shopType ? this.specs.get(ReportRegistry.key(platform, shopType, kind, subKind)) : undefined) ??
      this.specs.get(ReportRegistry.key(platform, null, kind, subKind)) ??
      null
    );
  }

  registerWriter(kind: IngestKind, w: Writer): void {
    this.writers.set(kind, w);
  }

  writer(kind: IngestKind): Writer | null {
    return this.writers.get(kind) ?? null;
  }
}
