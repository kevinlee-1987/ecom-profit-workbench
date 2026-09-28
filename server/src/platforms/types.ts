import type { IngestKind } from '../generated/prisma/enums.js';
import type { ReportRegistry } from '../ingest/registry.js';
import type { FeeRuleInput } from '../profit/core/schemas.js';
import type { FeeKind } from '../profit/core/types.js';

/** 取值和它的中文显示名 */
export interface Labeled {
  value: string;
  label: string;
}

/**
 * 利润计算需要的平台差异（原 profit/platforms.ts）：费率默认值、退款时可退还的平台费类型、
 * 账单原始类型 → FeeKind 的映射。都可能是【M0 校准】的占位值。
 */
export interface ProfitPlatform {
  feeDefaults: readonly FeeRuleInput[];
  refundableFeeKinds: readonly FeeKind[];
  mapBillType(rawType: string): { feeKind: FeeKind; unmapped: boolean };
}

/**
 * 一个平台的全部差异（009 research R2、data-model §B）。业务代码只通过 platform(p) 取这些差异，
 * 不写按平台的 if-else（宪章原则 V）。新增平台 = 新增一个描述并在 platforms/index.ts 注册。
 */
export interface PlatformDescriptor {
  platform: string;
  /** 平台名称：拼多多、淘宝 */
  label: string;
  /** 店铺类型；只有一种类型的平台为空 */
  shopTypes: readonly Labeled[];
  /** 每类报表允许的子类（上传时校验） */
  subKinds: Readonly<Record<IngestKind, readonly string[]>>;
  /** 子类的显示名 */
  subKindLabel(subKind: string): string | undefined;
  /** 推广计划类型（推广报表的子类、实时快照的计划类型） */
  planTypes: readonly Labeled[];
  /** 按店铺类型取利润口径 */
  profit(shopType: string | null | undefined): ProfitPlatform;
  /** 费用项在这个平台、这种店铺类型下的显示名 */
  feeLabel(feeKind: string, shopType: string | null | undefined): string;
  /** 注册这个平台的报表规格（003 ReportSpec）；M0 前没有 */
  registerReports(registry: ReportRegistry): void;
}
