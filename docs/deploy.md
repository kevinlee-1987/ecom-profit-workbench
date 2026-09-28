# 部署说明

> 当前阶段：M0 验证。以下是 M1 上线时的部署约束，随功能落地补充。

## 进程与机器

- 香港 VPS，Docker + PM2；web（Next.js）与 worker（`server/src/worker.ts`）分进程部署。
  worker 启动命令：`pnpm --filter @pdd-profit/server worker`（用 tsx 运行 TypeScript 源码；Node 自带的类型剥离不会把 `.js` 导入解析到 `.ts` 文件）。
- **web 与 worker 必须同机**，并共享临时目录 `/data/incoming`（环境变量 `INCOMING_DIR`）：上传先流式写入这里，worker 再从这里读取处理（003 research R2）。
  临时文件处理完即删除；worker 每小时清理超过 24 小时的残留文件。
- worker 启动时依次执行：替身检查 → 组装依赖 → 补发未发出的事件 → 注册定时任务（每小时清理临时目录、每天 03:30 清理过期原始文件、每天 04:00 处理到期的待删除店铺和租户）→ 消费队列。

## 反向代理（nginx）

- 必须设置 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`：服务端只取 X-Forwarded-For 的**最后一段**作为客户端 IP（验证码按 IP 限频依赖它），前面的段是客户端可以伪造的
- nginx 前面如果还有一层代理或 CDN，要改成由最外层代理覆盖该请求头，否则最后一段是那一层代理的地址

## 对象存储

- 腾讯云 COS 香港（ap-hongkong），代码只走 S3 兼容接口，可以切换到 R2。
- bucket 必须设为**私有**，不开公共读，不配置 CDN；只允许服务端密钥访问。
- 路径前缀 `tenants/{tenantId}/stores/{storeId}/raw/`；服务端所有读写都校验 key 属于当前租户。
- 原始文件保存 13 个月，由 worker 的清理任务删除（不用对象存储的生命周期规则，因为保存期按报表覆盖日期计算）。

## 密钥与环境变量

- `DATABASE_URL`、`REDIS_URL`、`S3_*`、`INCOMING_DIR`、`MAX_UPLOAD_MB` 等见 `server/.env.example`。
- 密钥只放在服务器的环境变量或密钥文件中，不进 git、不写进镜像；定期轮换 COS 密钥。
- `ADMIN_TOKEN` 只用于开发环境的运营方替身，生产环境不设置（设置了也不会生效）。
- 手机号密钥：`PHONE_ENC_KEY`（base64 编码的 32 字节，`openssl rand -base64 32`）和 `PHONE_HMAC_KEY`（至少 32 个字符）。
  **上线后不能更换**：换了之后已有手机号无法解密、也查不到账号；只放在服务器密钥文件中，并单独离线备份。
- `PUBLIC_ORIGIN` 设为正式域名（https），写请求的来源校验和一次性登录链接都用它；生产环境 Cookie 带 `Secure`。
- `EXTENSION_ID_ALLOWLIST` 填上架后的插件 ID（逗号分隔），不在列表中的插件不能连接。
- `DEFAULT_PLAN`：内测期 BETA；正式收费后改为 FREE。

## 登录与账号（001）

### 短信验证码（腾讯云短信）

1. 在腾讯云短信控制台申请**短信签名**（公司主体，需营业执照）和**验证码模板**（内容含一个变量：验证码），审核通过后记下 SDK AppID、签名、模板 ID。
2. 设置 `SMS_SENDER=tencent`、`TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY`、`TENCENT_SMS_SDK_APP_ID`、`TENCENT_SMS_SIGN_NAME`、`TENCENT_SMS_TEMPLATE_ID`、`TENCENT_SMS_REGION`。
   子账号密钥只授予短信和验证码两个产品的权限。
3. 人机验证（发送次数过多时触发）：在腾讯云验证码控制台创建应用，设置 `CAPTCHA=tencent`、`TENCENT_CAPTCHA_APP_ID`、`TENCENT_CAPTCHA_APP_SECRET_KEY`。
4. 生产环境 `SMS_SENDER=console` 或 `CAPTCHA=allow` 时启动失败（`auth/config.ts` 校验）。

资质就绪前，内测用运营后台的一次性登录链接开通账号（`AUTH_ONE_TIME_LINK_ENABLED=true`）；短信上线后关闭。

### 微信扫码登录（微信开放平台「网站应用」）

1. 开放平台完成开发者资质认证（公司主体），创建「网站应用」，授权回调域填正式域名。
2. 设置 `WECHAT_APPID`、`WECHAT_SECRET`、`WECHAT_REDIRECT_URI=https://<域名>/api/auth/wechat/callback`，再打开 `AUTH_WECHAT_ENABLED=true`；
   没打开时登录页不显示扫码入口，相关接口返回 404。
3. 需要 unionid：网站应用必须绑定到同一个开放平台账号下。

### 运营方账号

后台没有注册入口，账号在服务器上用脚本创建：

```bash
OPERATOR_PASSWORD='<至少 12 位>' pnpm --filter @pdd-profit/server exec tsx scripts/create-operator.ts <用户名>
```

脚本只打印一次 TOTP 密钥和认证器地址，立即用认证器 App 录入；密码不经过命令行参数。后台地址 `/admin`，登录需要密码 + 6 位动态码。
每个运营人员一个账号，不共用；人员离开时在数据库中把账号状态改为停用。

## AI 体检与企业微信推送（007）

- `LLM_PROVIDERS`：按顺序为默认 → 备用（DeepSeek、通义千问兼容模式）；上线前核对香港 VPS 能访问的端点和模型版本，并填写对应的 `DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`。**只在运营后台从未保存过模型配置时使用**：运营方在后台「模型配置」保存过任何模型后，以后台配置为准（008），换模型、换密钥不再需要改环境变量和重启。地址须为公网 https 域名（不带端口），否则启动失败
- 不要给 web、worker 设置 `NODE_USE_ENV_PROXY`：模型请求经代理出站时，连接前的内网地址检查会失效（008）
- `PLATFORM_SECRET_KEY`：`openssl rand -base64 32`，加密运营后台保存的大模型密钥（008），与 `PUSH_SECRET_KEY`、`PHONE_ENC_KEY` 分开，生产环境必填；**上线后不能更换**（换了之后已保存的模型密钥无法解密，需要在后台重新填写）
- `PUSH_SECRET_KEY`：`openssl rand -base64 32`，加密卖家的企业微信 Webhook；**上线后不能更换**（换了之后已保存的地址无法解密，需要卖家重新填写）
- `APP_BASE_URL`：推送消息里「查看完整报告」「打开看板」的链接前缀，https
- `OPS_WECOM_WEBHOOK`：运营群机器人地址；为空时运营告警只写日志
- worker 新增队列：`diagnosis`（并发 3）、`push-send`、`push-cron`（每日 9:00 摘要、每周一 9:00 自动体检、每 10 分钟超时扫描、每天 3:30 清理，均为北京时间）、`push-events`
- 生产环境缺少以上必需项时，web 和 worker 都会启动失败

## 上线前必须完成

- 替身替换（001 contracts/stub-replacements.md）：003、004、005 的替身已换成正式实现；生产环境不能设置 `DEV_STORE_BINDINGS`、`DEV_AUTH`。
  生产环境（`NODE_ENV=production`）检测到任何替身时，web 和 worker 都会拒绝启动。
- 初始化数据库：`prisma migrate deploy`，再运行 `prisma/seed.ts` 写入套餐（worker 启动时也会补齐）；创建至少一个运营方账号。
- 拼多多各类报表的 ReportSpec 与各映射表完成 M0 校准（`server/src/ingest/README.md`、`server/src/profit/README.md`）。
