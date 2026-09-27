# Contract: 替身与正式实现对照（FR-028、SC-006）

002–005 在 001 实现之前都用替身开发。下表列出每个替身由 001 的哪个实现替换，以及替换后需要通过哪些测试。
每一项替换完成后，把对应功能 tasks.md 中的替身替换任务（下表最后一列）标记为完成。

| 替身 | 定义位置 | 001 的正式实现 | 行为要点 | 需要通过的测试 | 对应的替身替换任务 |
|---|---|---|---|---|---|
| `SessionResolver` | 003 T022 | `server/src/auth/session-resolver.ts` | 按 research R1、R2 从 `sid` 解析出 `{userId, tenantId, role}`；成员关系不存在时返回 401 | 003 T029、004 T014、005 T044 的跨租户测试 | 003 T062 |
| `DeviceTokenResolver`（原来是 002 fake-001 + `VITE_DEV_DEVICE_TOKEN`） | 002 T015、T017 | `server/src/auth/device-token-resolver.ts` | 按 research R3；撤销、过期或成员关系不存在时返回 401 | 002 T016、T021 的端到端测试（改为连接真实服务端） | 002 T042 |
| `StoreBindingLookup` | 003 T021 | `server/src/tenancy/store-lookup.ts` | storeId 必须属于 scope.tenantId，并且 status = ACTIVE、syncEnabled = true，才允许上传；platformStoreId 必须与记录一致；另有运营方专用的 `ownerOfStore(storeId)` 反查租户（003 T057 重新解析接口用，业务接口不得调用）；`listStores(scope)` 返回该租户的全部店铺（004 共用成本「影响 N 个店铺」用） | 003 T028、T037 | 003 T062 |
| `QuotaChecker` | 003 T008（005 T073 复用） | `server/src/tenancy/quota.ts` | 按 research R11：checkUpload、checkRebuild、checkBind、peekAiDiagnosis / consumeAiDiagnosis、checkAutoDiagnosis；运营方发起的操作不计配额 | 003 T028（429）、005 T069、007 T058 | 003 T062、005 T077、007 T058 |
| `AdminAuth` | 003 T057 | `server/src/auth/operator-auth.ts` | 运营方会话，必须通过 TOTP；业务接口不接受运营方会话 | 003 T055 | 003 T062 |
| `PermissionChecker`（AllowAll / DenyAll） | 004 T005 | `server/src/shared/permissions.ts` | 按 contracts/permissions.md 的矩阵 | 004 T043 | 004 T045 |
| `VisibleRangeProvider`（返回 null，即不限） | 006 `server/src/dashboard/stubs/visible-range.ts` | `server/src/tenancy/visible-from.ts`（T046） | 返回当前套餐允许查看的最早日期（FR-023） | 006 T066 的套餐截取测试（免费版请求 8 天前的数据被截取） | 006 T066 |
| `MissingCostProvider` | 004 T033 | 由 005 T041 的 `missingCostSkus` 提供（与 001 无关，列在这里是为了完整） | | 004 T032 | 004 T045 |
| 店铺绑定与转移接口（fake-001） | 002 T015 | `web/app/api/stores/**`（contracts/http-api.md） | 按 002 contracts/server-api.md 的响应格式 | 002 T016 | 002 T042 |
| `/extension/connect` 页面（fake-001） | 002 T015 | `web/app/extension/connect/page.tsx` | extensionId 白名单；需要选择租户 | 002 T016 | 002 T042 |

替换全部完成后，`assertNoStubsInProduction()`（003 T008）在生产环境启动时应该找不到任何替身；001 的收尾任务要验证这一点。

## 替换进度（2026-09-27）

| 替身 | 状态 |
|---|---|
| SessionResolver、StoreBindingLookup、QuotaChecker、AdminAuth | 已替换（003 T062）；运营方开发令牌只在非生产且设置 `ADMIN_TOKEN` 时启用 |
| PermissionChecker、MissingCostProvider | 已替换（004 T045） |
| QuotaChecker（005 重算） | 已替换（005 T077） |
| DeviceTokenResolver、店铺绑定接口、`/extension/connect`（002 fake-001） | 服务端正式实现已完成；插件端到端验证待 002 T042（M0 后） |
| VisibleRangeProvider | 已替换（006 T066）：005 查询与 006 看板直接用按套餐计算的 `PlanVisibleRangeProvider`，没有经过替身阶段 |
| QuotaChecker（007 体检） | 已替换（007 T058）：直接使用 001 的 DbQuotaChecker |

生产配置下组装 003、004、005 与 001 的依赖不登记任何替身：`server/tests/integration/auth/no-stubs.test.ts`。
