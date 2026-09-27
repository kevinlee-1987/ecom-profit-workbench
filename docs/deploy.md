# 部署说明

> 当前阶段：M0 验证。以下是 M1 上线时的部署约束，随功能落地补充。

## 进程与机器

- 香港 VPS，Docker + PM2；web（Next.js）与 worker（`server/src/worker.ts`）分进程部署。
- **web 与 worker 必须同机**，并共享临时目录 `/data/incoming`（环境变量 `INCOMING_DIR`）：上传先流式写入这里，worker 再从这里读取处理（003 research R2）。
  临时文件处理完即删除；worker 每小时清理超过 24 小时的残留文件。
- worker 启动时依次执行：替身检查 → 组装依赖 → 补发未发出的事件 → 注册定时任务（每小时清理临时目录、每天 03:30 清理过期原始文件）→ 消费队列。

## 对象存储

- 腾讯云 COS 香港（ap-hongkong），代码只走 S3 兼容接口，可以切换到 R2。
- bucket 必须设为**私有**，不开公共读，不配置 CDN；只允许服务端密钥访问。
- 路径前缀 `tenants/{tenantId}/stores/{storeId}/raw/`；服务端所有读写都校验 key 属于当前租户。
- 原始文件保存 13 个月，由 worker 的清理任务删除（不用对象存储的生命周期规则，因为保存期按报表覆盖日期计算）。

## 密钥与环境变量

- `DATABASE_URL`、`REDIS_URL`、`S3_*`、`INCOMING_DIR`、`MAX_UPLOAD_MB` 等见 `server/.env.example`。
- 密钥只放在服务器的环境变量或密钥文件中，不进 git、不写进镜像；定期轮换 COS 密钥。
- `ADMIN_TOKEN` 只用于开发环境的运营方替身，生产环境不设置。

## 上线前必须完成

- 替换全部替身（001 contracts/stub-replacements.md、003 T062）：`DevSessionResolver`、`InMemoryStoreBindingLookup`、`AllowAllQuotaChecker`、`DevAdminTokenAuth`、`LogPurgeAcker`（003），`AllowAllPermissionChecker`、`EmptyMissingCostProvider`（004）；页面上的开发身份 cookie（`dev_session`）同样只在非生产环境生效。
  生产环境（`NODE_ENV=production`）检测到任何替身时，web 和 worker 都会拒绝启动。
- 拼多多各类报表的 ReportSpec 与各映射表完成 M0 校准（`server/src/ingest/README.md`、`server/src/profit/README.md`）。
