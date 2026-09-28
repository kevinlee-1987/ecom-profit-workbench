import { createCaptchaVerifier } from '@pdd-profit/server/auth/captcha/index.js';
import { loadAuthConfig } from '@pdd-profit/server/auth/config.js';
import type { AuthDeps } from '@pdd-profit/server/auth/signup.js';
import { createSmsSender } from '@pdd-profit/server/auth/sms/index.js';
import { WechatApiClient, type WechatDeps } from '@pdd-profit/server/auth/wechat.js';
import type { IngestDeps } from '@pdd-profit/server/ingest/deps.js';
import { createIngestDeps } from '@pdd-profit/server/ingest/factory.js';
import type { CostDeps } from '@pdd-profit/server/costs/deps.js';
import { createCostDeps } from '@pdd-profit/server/costs/factory.js';
import type { ProfitDeps } from '@pdd-profit/server/profit/deps.js';
import { createProfitDeps, profitMissingCostProvider } from '@pdd-profit/server/profit/factory.js';
import type { DiagnosisDeps } from '@pdd-profit/server/diagnosis/deps.js';
import { createDiagnosisDeps } from '@pdd-profit/server/diagnosis/factory.js';
import { envProviderSummary, type AdminConfigDeps } from '@pdd-profit/server/admin-config/deps.js';
import { loadDiagnosisPushConfig } from '@pdd-profit/server/shared/config/diagnosis-push.js';
import type { PushDeps } from '@pdd-profit/server/push/deps.js';
import { createPushDeps } from '@pdd-profit/server/push/factory.js';

/** 003 依赖的进程内单例（web 与 worker 同机部署、共享 incoming 目录，research R2） */
let deps: IngestDeps | null = null;

export function ingestDeps(): IngestDeps {
  deps ??= createIngestDeps();
  return deps;
}

/** 仅供测试：注入依赖 */
export function setIngestDepsForTest(d: IngestDeps | null): void {
  deps = d;
}

/** 004 的依赖：数据库、Redis、incoming、店铺绑定与 003 共用 */
let costs: CostDeps | null = null;

export function costDeps(): CostDeps {
  costs ??= createCostDeps(ingestDeps(), process.env, { missing: profitMissingCostProvider(profitDeps()) });
  return costs;
}

/** 仅供测试：注入依赖 */
export function setCostDepsForTest(d: CostDeps | null): void {
  costs = d;
}

/** 005 的依赖：数据库、Redis、店铺绑定、配额与 003 共用 */
let profit: ProfitDeps | null = null;

export function profitDeps(): ProfitDeps {
  profit ??= createProfitDeps(ingestDeps());
  return profit;
}

/** 001 登录的依赖 */
let auth: AuthDeps | null = null;

export function authDeps(): AuthDeps {
  if (!auth) {
    const cfg = loadAuthConfig();
    const base = ingestDeps();
    auth = { db: base.db, redis: base.redis, cfg, sms: createSmsSender(cfg), captcha: createCaptchaVerifier(cfg) };
  }
  return auth;
}

/** 仅供测试 */
export function setAuthDepsForTest(d: AuthDeps | null): void {
  auth = d;
  wechat = null;
}

/** 微信扫码登录的依赖：没有配置 appId / secret 时，授权码换 unionid 会直接失败（入口本身由 AUTH_WECHAT_ENABLED 控制） */
let wechat: WechatDeps | null = null;

export function wechatDeps(): WechatDeps {
  if (!wechat) {
    const a = authDeps();
    wechat = { ...a, wechat: new WechatApiClient({ appId: a.cfg.wechat.appId ?? '', secret: a.cfg.wechat.secret ?? '' }) };
  }
  return wechat;
}

/** 仅供测试 */
export function setWechatDepsForTest(d: WechatDeps | null): void {
  wechat = d;
}

/** Cookie 是否加 Secure：生产环境或对外地址是 https */
export function secureCookies(): boolean {
  const cfg = authDeps().cfg;
  return cfg.production || cfg.publicOrigin.startsWith('https://');
}

/** 007 体检的依赖：查询层、店铺、可查看范围与 005/006 共用 */
let diagnosis: DiagnosisDeps | null = null;

export function diagnosisDeps(): DiagnosisDeps {
  if (!diagnosis) {
    const p = profitDeps();
    diagnosis = createDiagnosisDeps({ db: p.db, redis: p.redis, stores: p.stores, visible: p.visible });
  }
  return diagnosis;
}

/** 仅供测试 */
export function setDiagnosisDepsForTest(d: DiagnosisDeps | null): void {
  diagnosis = d;
}

/** 007 推送的依赖（设置、测试消息） */
let push: PushDeps | null = null;

export function pushDeps(): PushDeps {
  if (!push) {
    const p = profitDeps();
    push = createPushDeps({ db: p.db, redis: p.redis });
  }
  return push;
}

/** 仅供测试 */
export function setPushDepsForTest(d: PushDeps | null): void {
  push = d;
}

/** 008 运营后台配置（模型与套餐）的依赖 */
let adminConfig: AdminConfigDeps | null = null;

export function adminConfigDeps(): AdminConfigDeps {
  if (!adminConfig) {
    const base = ingestDeps();
    adminConfig = { db: base.db, redis: base.redis, secretKey: loadDiagnosisPushConfig().platformSecretKey, envSummary: envProviderSummary() };
  }
  return adminConfig;
}

/** 仅供测试：替换依赖（例如注入假的模型工厂） */
export function setAdminConfigDepsForTest(d: AdminConfigDeps | null): void {
  adminConfig = d;
}
