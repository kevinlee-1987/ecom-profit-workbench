import { registerStub } from '../stubs.js';
import type { TenantScope } from '../tenant/scope.js';

export interface StoreBinding {
  storeId: string;
  tenantId: string;
  platform: string;
  /** 009：店铺类型（淘宝平台：TAOBAO / TMALL）；只有一种店铺的平台为空 */
  shopType?: string | null;
  platformStoreId: string;
  status: 'ACTIVE' | 'UNBOUND' | 'PENDING_DELETE' | 'TRANSFERRED_OUT';
  syncEnabled: boolean;
}

/**
 * 店铺绑定查询（003 T021、001 contracts/stub-replacements.md）。
 * 正式实现由 001 提供（server/src/tenancy/store-lookup.ts），查询 001 的 Store 表。
 */
export interface StoreBindingLookup {
  /** 店铺属于该租户时返回绑定信息，否则返回 null（调用方按 404 处理，不区分「不存在」和「不属于」） */
  getBinding(scope: TenantScope, storeId: string): Promise<StoreBinding | null>;
  /**
   * 运营方专用：按 storeId 反查所属租户（003 T057 重新解析接口不接收 tenantId）。
   * 业务接口不得调用——业务请求的租户只能来自会话（宪章原则 II）。
   */
  ownerOfStore(storeId: string): Promise<string | null>;
  /** 该租户下的全部店铺（004 共用成本「影响 N 个店铺」、成本模板） */
  listStores(scope: TenantScope): Promise<StoreBinding[]>;
}

/**
 * 替身：内存中的绑定表。开发环境可以用环境变量 DEV_STORE_BINDINGS（JSON 数组）初始化，测试中直接传入。
 */
export class InMemoryStoreBindingLookup implements StoreBindingLookup {
  private readonly bindings: StoreBinding[];

  constructor(bindings: StoreBinding[] = []) {
    registerStub('InMemoryStoreBindingLookup');
    this.bindings = [...bindings];
  }

  static fromEnv(raw: string | undefined = process.env.DEV_STORE_BINDINGS): InMemoryStoreBindingLookup {
    return new InMemoryStoreBindingLookup(raw ? (JSON.parse(raw) as StoreBinding[]) : []);
  }

  add(b: StoreBinding): void {
    this.bindings.push(b);
  }

  async getBinding(scope: TenantScope, storeId: string): Promise<StoreBinding | null> {
    return this.bindings.find((b) => b.storeId === storeId && b.tenantId === scope.tenantId) ?? null;
  }

  async listStores(scope: TenantScope): Promise<StoreBinding[]> {
    return this.bindings.filter((b) => b.tenantId === scope.tenantId);
  }

  async ownerOfStore(storeId: string): Promise<string | null> {
    return this.bindings.find((b) => b.storeId === storeId)?.tenantId ?? null;
  }
}
