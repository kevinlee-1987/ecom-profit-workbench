# Contract: 004 发出的事件

所有事件都通过共享 outbox 发出（research R8）：在业务事务中写入 `OutboxEvent`，worker 通过 `shared/events.ts` 的 `publish` 发出后设置 `emittedAt`。
004 接收 `ingest.completed` 时，在自己的队列 `cost-events` 上订阅（分发机制见 003 contracts/events-and-jobs.md）。

## `cost.changed`（005 订阅）

```ts
{ tenantId: string;
  storeId?: string;                                   // 所有 keys 都属于同一个店铺时填写；有共用记录变化时为空
  keys: { keyType: 'MERCHANT_CODE' | 'SKU_ID' | 'PRODUCT_ID'; keyValue: string; storeId?: string }[];
  effectiveFrom: string }                             // YYYY-MM-DD，本次变更中最早的受影响日期；1970-01-01 表示从全部历史开始
```

- 一次导入提交只发一条；在线的调价、修正、删除每次发一条。
- 受影响日期的计算（research R8）：
  - 新增：取新记录的 effectiveFrom
  - 修正：取修正前和修正后 effectiveFrom 中较早的那个
  - 删除：取被删除记录的 effectiveFrom
- 005 从 effectiveFrom 起重算所有匹配这些键的订单。共用记录（storeId 为空）的变化会影响该租户下的所有店铺。

## `config.changed`（005 订阅）

```ts
{ tenantId: string; storeId: string; what: 'SELLER_FEE'; productId?: string; effectiveFrom: string }
```

- 只修改了 returnRecoveryRatio 时，005 只需要重算退货退款的订单（spec US4-3）。为此 payload 中增加可选字段 `fields: ('waybill' | 'packaging' | 'returnRecovery')[]`，005 可以据此缩小重算范围。

## 对 005 的要求（已同步到 005 的 contracts/jobs.md 和 tasks）

- `cost.changed.keys` 改为 `{keyType, keyValue, storeId?}` 格式，替换原来的 `{merchantCode?, skuId?}`。
- `config.changed.what` 中的 `SELLER_FEE` 由 004 发出；`FEE_RULE` 仍由 005 自己发出。
