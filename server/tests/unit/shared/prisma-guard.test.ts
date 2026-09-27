import { describe, expect, it } from 'vitest';
import { assertTenantScoped, TenantScopeError } from '../../../src/shared/tenant/prisma-guard.js';

describe('Prisma 租户守卫（005 research R12）', () => {
  it('缺少 tenantId 的查询抛错', () => {
    expect(() => assertTenantScoped('IngestBatch', 'findMany', { where: { storeId: 's1' } })).toThrow(TenantScopeError);
    expect(() => assertTenantScoped('IngestBatch', 'findUnique', { where: { id: 'b1' } })).toThrow(TenantScopeError);
    expect(() => assertTenantScoped('IngestBatch', 'count', {})).toThrow(TenantScopeError);
    expect(() => assertTenantScoped('IngestBatch', 'deleteMany', undefined)).toThrow(TenantScopeError);
  });

  it('带 tenantId 的查询放行', () => {
    expect(() => assertTenantScoped('IngestBatch', 'findMany', { where: { tenantId: 't1', storeId: 's1' } })).not.toThrow();
    expect(() => assertTenantScoped('IngestBatch', 'findFirst', { where: { tenantId: { equals: 't1' } } })).not.toThrow();
    expect(() => assertTenantScoped('IngestBatch', 'updateMany', { where: { AND: [{ tenantId: 't1' }, { id: 'b1' }] }, data: {} })).not.toThrow();
  });

  it('复合唯一键中的 tenantId 也算', () => {
    expect(() =>
      assertTenantScoped('SyncStatus', 'findUnique', { where: { tenantId_storeId_kind: { tenantId: 't1', storeId: 's1', kind: 'ORDER' } } }),
    ).not.toThrow();
  });

  it('只在 OR 分支里出现 tenantId 不算（可能漏掉其他租户的行）', () => {
    expect(() => assertTenantScoped('IngestBatch', 'findMany', { where: { OR: [{ tenantId: 't1' }, { storeId: 's1' }] } })).toThrow(
      TenantScopeError,
    );
  });

  it('空字符串 tenantId 不算', () => {
    expect(() => assertTenantScoped('IngestBatch', 'findMany', { where: { tenantId: '' } })).toThrow(TenantScopeError);
  });

  it('写入时 data 必须带 tenantId（createMany 的每一行都要带）', () => {
    expect(() => assertTenantScoped('IngestBatch', 'create', { data: { storeId: 's1' } })).toThrow(TenantScopeError);
    expect(() => assertTenantScoped('IngestBatch', 'create', { data: { tenantId: 't1' } })).not.toThrow();
    expect(() => assertTenantScoped('IngestRowError', 'createMany', { data: [{ tenantId: 't1' }, { batchId: 'b' }] })).toThrow(
      TenantScopeError,
    );
    expect(() => assertTenantScoped('IngestRowError', 'createMany', { data: [{ tenantId: 't1' }, { tenantId: 't1' }] })).not.toThrow();
  });

  it('upsert 的 where 和 create 都要带 tenantId', () => {
    expect(() => assertTenantScoped('SyncStatus', 'upsert', { where: { tenantId_storeId_kind: { tenantId: 't1' } }, create: {} })).toThrow(
      TenantScopeError,
    );
    expect(() =>
      assertTenantScoped('SyncStatus', 'upsert', { where: { tenantId_storeId_kind: { tenantId: 't1' } }, create: { tenantId: 't1' }, update: {} }),
    ).not.toThrow();
  });

  it('非模型操作（如事务、raw SQL）不经过守卫', () => {
    expect(() => assertTenantScoped(undefined, '$queryRaw', {})).not.toThrow();
  });

  it('空的批量写入放行；批量写入中任何一行缺 tenantId 都拦下', () => {
    expect(() => assertTenantScoped('Order', 'createMany', { data: [] })).not.toThrow();
    expect(() => assertTenantScoped('Order', 'createMany', { data: [{ tenantId: 't1' }, { orderNo: 'x' }] })).toThrow(TenantScopeError);
  });
});
