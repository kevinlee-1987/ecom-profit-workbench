/**
 * Prisma 租户守卫（005 research R12 的第二层防护）：对业务表的查询和写入，where / data 中缺少 tenantId 就直接抛错。
 * 第一层防护是 repo 函数必须接收 TenantScope；这一层兜住 repo 中漏写过滤条件的情况。
 * raw SQL 不经过这里，必须自己带 tenant_id 条件，并由各功能的跨租户测试覆盖。
 */

export class TenantScopeError extends Error {
  constructor(model: string, operation: string) {
    super(`${model}.${operation} 缺少 tenantId 条件（宪章原则 II）`);
    this.name = 'TenantScopeError';
  }
}

/** 不属于任何租户的表（例如运营方账号）。新增时必须在 code review 中说明理由 */
export const GLOBAL_MODELS: ReadonlySet<string> = new Set<string>([
  // 001 的全局身份与配置表：它们本身就是租户隔离的依据，不是业务数据（001 data-model 开头的约定）
  'User',
  'ConsentRecord',
  'Session',
  'Tenant',
  'Plan',
  'StoreTransferAudit',
  'OperatorAccount',
  'OperatorSession',
  'OneTimeLoginLink',
  // 审计日志：tenantId 可以为空（运营方的全局操作）；只经 shared/audit.ts 的 writeAudit 写入，只由运营后台查询
  'AuditLog',
  // 008 平台配置：大模型厂商与配置版本号，只有运营方接口能读写（008 research R10）
  'LlmProvider',
  'PlatformConfig',
]);

const WHERE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);
const CREATE_OPS = new Set(['create', 'createMany', 'createManyAndReturn']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function tenantValueOk(v: unknown): boolean {
  if (typeof v === 'string') return v.length > 0;
  return isObj(v) && typeof v['equals'] === 'string' && v['equals'].length > 0;
}

/** where 中有 tenantId：顶层字段、复合唯一键里的字段，或 AND 数组中的某一项 */
export function whereHasTenant(where: unknown): boolean {
  if (!isObj(where)) return false;
  if (tenantValueOk(where['tenantId'])) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === 'AND') {
      const list = Array.isArray(value) ? value : [value];
      if (list.some(whereHasTenant)) return true;
    } else if (key !== 'OR' && key !== 'NOT' && isObj(value) && tenantValueOk(value['tenantId'])) {
      return true; // 复合唯一键，如 { tenantId_storeId_kind: { tenantId, storeId, kind } }
    }
  }
  return false;
}

function dataHasTenant(data: unknown): boolean {
  // 空的批量写入不写任何行，放行（调用方按条件拼出的批次可能为空）
  if (Array.isArray(data)) return data.every(dataHasTenant);
  return isObj(data) && tenantValueOk(data['tenantId']);
}

/** 校验一次 Prisma 操作带了租户条件；由 Client Extension 在每次查询前调用 */
export function assertTenantScoped(model: string | undefined, operation: string, args: unknown): void {
  if (!model || GLOBAL_MODELS.has(model)) return;
  const a = isObj(args) ? args : {};
  if (WHERE_OPS.has(operation)) {
    if (!whereHasTenant(a['where'])) throw new TenantScopeError(model, operation);
    return;
  }
  if (CREATE_OPS.has(operation)) {
    if (!dataHasTenant(a['data'])) throw new TenantScopeError(model, operation);
    return;
  }
  if (operation === 'upsert') {
    if (!whereHasTenant(a['where']) || !dataHasTenant(a['create'])) throw new TenantScopeError(model, operation);
  }
}
