import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 端到端测试环境（006 T002）：独立的数据库 pdd_e2e 和 Redis 2 号库，不与集成测试共用；web、worker、seed 用同一套变量。
 * 数据库和 Redis 在 server/docker-compose.test.yml 的容器中。
 */
export const WEB_PORT = 3100;
export const MOCK_WECOM_PORT = 3199;
export const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;
export const MOCK_WECOM_URL = `http://127.0.0.1:${MOCK_WECOM_PORT}`;

export const E2E_ENV: Record<string, string> = {
  DATABASE_URL: process.env.DATABASE_URL_E2E ?? 'postgresql://pdd:pdd@127.0.0.1:55532/pdd_e2e',
  REDIS_URL: process.env.REDIS_URL_E2E ?? 'redis://127.0.0.1:56479/2',
  S3_ENDPOINT: 'http://127.0.0.1:59000',
  S3_BUCKET: 'pdd-raw-test',
  S3_REGION: 'ap-hongkong',
  S3_ACCESS_KEY: 'pddminio',
  S3_SECRET_KEY: 'pddminio-secret',
  S3_FORCE_PATH_STYLE: 'true',
  INCOMING_DIR: join(tmpdir(), 'pdd-e2e-incoming'),
  PUBLIC_ORIGIN: BASE_URL,
  // 推送消息里的链接前缀；开发环境只允许 http://localhost
  APP_BASE_URL: `http://localhost:${WEB_PORT}`,
  // 企业微信请求改发到本地 mock（仅非生产，见 server/src/push/factory.ts）
  WECOM_MOCK_URL: MOCK_WECOM_URL,
  // 不配置大模型密钥：体检改用模板生成，结果稳定
  DEEPSEEK_API_KEY: '',
  DASHSCOPE_API_KEY: '',
  DEV_AUTH: '',
};

export const AUTH_DIR = join(import.meta.dirname, '.auth');
export const SEED_FILE = join(AUTH_DIR, 'seed.json');
