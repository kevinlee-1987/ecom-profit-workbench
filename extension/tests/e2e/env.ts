import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 插件端到端测试的环境（与 wxt.config.ts 的 e2e 模式一致） */
export const API_PORT = 3100;
export const MOCK_PDD_PORT = 3299;
export const MOCK_TAOBAO_PORT = 3298;
export const API = `http://localhost:${API_PORT}`;
export const MOCK_PDD = `http://localhost:${MOCK_PDD_PORT}`;
export const MOCK_TAOBAO = `http://localhost:${MOCK_TAOBAO_PORT}`;
export const EXTENSION_DIR = join(import.meta.dirname, '../../build/chrome-mv3-e2e');
export const EXTENSION_ID = (JSON.parse(readFileSync(join(import.meta.dirname, 'dev-extension-key.json'), 'utf8')) as { id: string }).id;
export const SEED_FILE = join(tmpdir(), 'pdd-extension-e2e-seed.json');

export interface ExtensionSeed {
  owner: { tenantId: string; sid: string; viewerSid: string };
  /** 每个测试文件各用一个卖家：us2 → 0、us3 → 1、us4 → 2、us5 → 3、multi-platform → 4 */
  sellers: string[];
  other: { tenantId: string; sid: string };
  free: { tenantId: string; sid: string };
}
