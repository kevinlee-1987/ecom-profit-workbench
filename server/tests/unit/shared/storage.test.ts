import { describe, expect, it } from 'vitest';
import { assertKeyInTenant, CrossTenantKeyError, rawKey, storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';

const t1 = tenantScope('t1');

describe('对象存储路径（宪章原则 II）', () => {
  it('rawKey 格式：tenants/{tenantId}/stores/{storeId}/raw/{kind}/{yyyy-mm}/{batchId}.{ext}，年月按北京时间', () => {
    // 2026-08-31 17:00 UTC = 北京时间 9 月 1 日 01:00
    expect(rawKey(t1, 's1', 'ORDER', 'b-1', 'csv', new Date('2026-08-31T17:00:00Z'))).toBe(
      'tenants/t1/stores/s1/raw/ORDER/2026-09/b-1.csv',
    );
  });

  it('传入其他租户的 key 时抛错', () => {
    expect(() => assertKeyInTenant(t1, 'tenants/t2/stores/s1/raw/ORDER/2026-09/b.csv')).toThrow(CrossTenantKeyError);
    expect(() => assertKeyInTenant(t1, 'tenants/t1/../t2/x')).toThrow(CrossTenantKeyError);
    expect(() => assertKeyInTenant(t1, 'tenants/t10/stores/s1/x')).toThrow(CrossTenantKeyError);
    expect(() => assertKeyInTenant(t1, 'tenants/t1/stores/s1/raw/x')).not.toThrow();
  });

  it('路径中的 id 不允许出现斜杠等特殊字符', () => {
    expect(() => storePrefix(t1, 's1/../s2')).toThrow('storeId 含有非法字符');
    expect(() => rawKey(tenantScope('t1/x'), 's1', 'ORDER', 'b', 'csv', new Date())).toThrow('tenantId 含有非法字符');
  });
});
