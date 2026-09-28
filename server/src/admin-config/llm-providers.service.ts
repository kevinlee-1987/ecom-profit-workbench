import { z } from 'zod';
import type { LlmProvider as LlmProviderRow, Prisma } from '../generated/prisma/client.js';
import { LlmError, type LlmErrorCode, type LlmRequest } from '../diagnosis/llm/provider.js';
import { writeAudit } from '../shared/audit.js';
import type { Tx } from '../shared/db.js';
import { HttpError, isUniqueViolation, notFoundError } from '../shared/http-error.js';
import { log } from '../shared/log.js';
import { SecretBox } from '../shared/secret-box.js';
import { bumpVersion } from './config-version.js';
import { defaultProviderFactory, type AdminConfigDeps, type EnvProviderSummary, type ProviderConfig } from './deps.js';
import { maskSecret } from './mask.js';
import { parseProviderUrl } from './url-guard.js';

/**
 * 模型配置（008 US1，contracts/admin-api.md 第 1 节）。
 * 所有写操作在一个事务内完成：版本号比较并加一（R7）→ 校验与写入 → 检查「是否还有启用的模型」（R8）→ 审计（R9）；任何一步失败整体回滚。
 * 密钥只以 AES-256-GCM 密文（base64）和脱敏值保存；任何返回值、日志、审计都不含密钥明文或密文。
 */

export interface ProviderView {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  position: number;
  enabled: boolean;
  updatedAt: string;
}

const view = (r: LlmProviderRow): ProviderView => ({ id: r.id, name: r.name, baseUrl: r.baseUrl, model: r.model, apiKeyMasked: r.apiKeyMasked, position: r.position, enabled: r.enabled, updatedAt: r.updatedAt.toISOString() });
/** 审计中记录的字段（不含任何密钥信息） */
const auditFields = (r: Pick<LlmProviderRow, 'name' | 'baseUrl' | 'model' | 'position' | 'enabled'>) => ({ name: r.name, baseUrl: r.baseUrl, model: r.model, position: r.position, enabled: r.enabled });

const reason = z.string().trim().min(1).max(200);
const expectedVersion = z.number().int().min(0);
const name = z.string().trim().min(1).max(30);
const model = z.string().trim().min(1).max(100);
const apiKey = z.string().trim().min(1).max(500);
const baseUrl = z.string().max(300);

const createBody = z.object({ name, baseUrl, model, apiKey, enabled: z.boolean().default(true), expectedVersion, reason, confirmNoProvider: z.boolean().optional() });
const updateBody = z.object({ name: name.optional(), baseUrl: baseUrl.optional(), model: model.optional(), apiKey: apiKey.optional(), enabled: z.boolean().optional(), expectedVersion, reason, confirmNoProvider: z.boolean().optional() });
const removeBody = z.object({ expectedVersion, reason, confirmNoProvider: z.boolean().optional() });
const orderBody = z.object({ ids: z.array(z.string().min(1)).min(1).max(50), expectedVersion, reason });
const testBody = z.union([
  z.object({ id: z.string().min(1) }).strict(),
  z.object({ draft: z.object({ id: z.string().min(1).optional(), baseUrl, model, apiKey: apiKey.optional() }) }).strict(),
]);

const FIELD_NAMES: Record<string, string> = { name: '名称', baseUrl: '接口地址', model: '模型名', apiKey: '密钥', reason: '原因', expectedVersion: '版本号', ids: '排序', enabled: '启用' };

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const fields = [...new Set(r.error.issues.map((i) => FIELD_NAMES[String(i.path[0] ?? '')] ?? String(i.path[0] ?? '请求')))];
  throw new HttpError(400, 'VALIDATION', `请检查：${fields.join('、')}`);
}

const nameTaken = () => new HttpError(409, 'NAME_TAKEN', '模型名称已存在');
/** 改了接口地址却沿用已保存的密钥：拒绝，否则可以把密钥发到别的地址（008 安全审查） */
const keyRequired = () => new HttpError(400, 'KEY_REQUIRED', '修改接口地址后请重新填写密钥');

/** 操作后没有任何启用的模型时，必须带 confirmNoProvider（R8） */
async function ensureEnabledOrConfirmed(tx: Tx, confirmed: boolean | undefined): Promise<void> {
  if (confirmed) return;
  if ((await tx.llmProvider.count({ where: { enabled: true } })) === 0) throw new HttpError(409, 'NEEDS_CONFIRM', '没有可用的模型，体检将全部改用模板报告（不扣次数）');
}

async function audit(tx: Tx, operatorId: string, targetId: string, before: Prisma.InputJsonValue | undefined, after: Prisma.InputJsonValue, why: string): Promise<void> {
  await writeAudit(tx, { tenantId: null, actorType: 'OPERATOR', actorId: operatorId, action: 'platform.llm.update', targetType: 'LlmProvider', targetId, ...(before !== undefined ? { before } : {}), after, reason: why });
}

/** 事务 + 名称唯一冲突兜底（并发创建同名时由唯一索引报错） */
async function inTx<T>(d: AdminConfigDeps, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await d.db.$transaction(fn);
  } catch (e) {
    if (!(e instanceof HttpError) && isUniqueViolation(e)) throw nameTaken();
    throw e;
  }
}

export async function listProviders(d: AdminConfigDeps): Promise<{ source: 'DB' | 'ENV'; version: number; items: ProviderView[]; env: EnvProviderSummary[] }> {
  const cfg = await d.db.platformConfig.findUnique({ where: { key: 'llm' } });
  if (!cfg) return { source: 'ENV', version: 0, items: [], env: d.envSummary };
  const rows = await d.db.llmProvider.findMany({ orderBy: { position: 'asc' } });
  return { source: 'DB', version: cfg.version, items: rows.map(view), env: d.envSummary };
}

export async function createProvider(d: AdminConfigDeps, operatorId: string, body: unknown): Promise<{ version: number; item: ProviderView }> {
  const b = parse(createBody, body);
  const url = parseProviderUrl(b.baseUrl);
  const box = new SecretBox(d.secretKey);
  return inTx(d, async (tx) => {
    const version = await bumpVersion(tx, 'llm', b.expectedVersion, operatorId);
    if (await tx.llmProvider.findUnique({ where: { name: b.name }, select: { id: true } })) throw nameTaken();
    const position = await tx.llmProvider.count();
    const row = await tx.llmProvider.create({
      data: { name: b.name, baseUrl: url, model: b.model, apiKeyEnc: box.seal(b.apiKey).toString('base64'), apiKeyMasked: maskSecret(b.apiKey), position, enabled: b.enabled, updatedBy: operatorId },
    });
    await ensureEnabledOrConfirmed(tx, b.confirmNoProvider);
    await audit(tx, operatorId, row.id, undefined, { op: 'create', ...auditFields(row), apiKey: '已设置' }, b.reason);
    return { version, item: view(row) };
  });
}

export async function updateProvider(d: AdminConfigDeps, operatorId: string, id: string, body: unknown): Promise<{ version: number; item: ProviderView }> {
  const b = parse(updateBody, body);
  const url = b.baseUrl !== undefined ? parseProviderUrl(b.baseUrl) : undefined;
  const box = new SecretBox(d.secretKey);
  return inTx(d, async (tx) => {
    const version = await bumpVersion(tx, 'llm', b.expectedVersion, operatorId);
    const before = await tx.llmProvider.findUnique({ where: { id } });
    if (!before) throw notFoundError('模型');
    if (b.name !== undefined && b.name !== before.name && (await tx.llmProvider.findUnique({ where: { name: b.name }, select: { id: true } }))) throw nameTaken();
    if (url !== undefined && url !== before.baseUrl && b.apiKey === undefined) throw keyRequired();
    const row = await tx.llmProvider.update({
      where: { id },
      data: {
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(url !== undefined ? { baseUrl: url } : {}),
        ...(b.model !== undefined ? { model: b.model } : {}),
        ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
        ...(b.apiKey !== undefined ? { apiKeyEnc: box.seal(b.apiKey).toString('base64'), apiKeyMasked: maskSecret(b.apiKey) } : {}),
        updatedBy: operatorId,
      },
    });
    await ensureEnabledOrConfirmed(tx, b.confirmNoProvider);
    await audit(tx, operatorId, id, auditFields(before), { op: 'update', ...auditFields(row), ...(b.apiKey !== undefined ? { apiKey: '已更换' } : {}) }, b.reason);
    return { version, item: view(row) };
  });
}

export async function removeProvider(d: AdminConfigDeps, operatorId: string, id: string, body: unknown): Promise<{ version: number }> {
  const b = parse(removeBody, body);
  return inTx(d, async (tx) => {
    const version = await bumpVersion(tx, 'llm', b.expectedVersion, operatorId);
    const before = await tx.llmProvider.findUnique({ where: { id } });
    if (!before) throw notFoundError('模型');
    await tx.llmProvider.delete({ where: { id } });
    const rest = await tx.llmProvider.findMany({ orderBy: { position: 'asc' }, select: { id: true } });
    for (const [i, r] of rest.entries()) await tx.llmProvider.update({ where: { id: r.id }, data: { position: i } });
    await ensureEnabledOrConfirmed(tx, b.confirmNoProvider);
    await audit(tx, operatorId, id, auditFields(before), { op: 'delete' }, b.reason);
    return { version };
  });
}

export async function reorderProviders(d: AdminConfigDeps, operatorId: string, body: unknown): Promise<{ version: number; items: ProviderView[] }> {
  const b = parse(orderBody, body);
  return inTx(d, async (tx) => {
    const version = await bumpVersion(tx, 'llm', b.expectedVersion, operatorId);
    const all = await tx.llmProvider.findMany({ orderBy: { position: 'asc' } });
    const ids = new Set(b.ids);
    if (ids.size !== b.ids.length || ids.size !== all.length || all.some((r) => !ids.has(r.id))) throw new HttpError(400, 'VALIDATION', '排序必须恰好包含全部模型');
    const byId = new Map(all.map((r) => [r.id, r]));
    for (const [i, id] of b.ids.entries()) await tx.llmProvider.update({ where: { id }, data: { position: i, updatedBy: operatorId } });
    await audit(tx, operatorId, 'order', { order: all.map((r) => r.name) }, { op: 'reorder', order: b.ids.map((id) => byId.get(id)?.name ?? id) }, b.reason);
    return { version, items: (await tx.llmProvider.findMany({ orderBy: { position: 'asc' } })).map(view) };
  });
}

/** 测试连接的固定内容：不含任何卖家数据（spec FR-008、research R5） */
export const TEST_REQUEST: LlmRequest = { system: '你是连接测试。', user: '请只回复 JSON：{"ok":true}', jsonSchema: {}, timeoutMs: 25_000 };

const TEST_ERRORS: Record<LlmErrorCode, string> = {
  CONFIG: '请求被拒绝，请检查密钥和模型名',
  TIMEOUT: '超时（25 秒内没有响应）',
  NETWORK: '无法连接到接口地址',
  RATE_LIMIT: '模型服务限流，请稍后再试',
  SERVER: '模型服务出错',
  BAD_RESPONSE: '返回格式不符合要求（需要兼容 OpenAI 的对话接口并支持 JSON 输出）',
  URL_BLOCKED: '接口地址解析到了内网或保留地址，已拒绝',
};

const TESTS_PER_MINUTE = 10;

export async function testConnection(d: AdminConfigDeps, operatorId: string, body: unknown): Promise<{ ok: boolean; ms: number; error?: string }> {
  const rateKey = `rate:llm-test:${operatorId}:${Math.floor(Date.now() / 60_000)}`;
  const n = await d.redis.incr(rateKey);
  if (n === 1) await d.redis.expire(rateKey, 60);
  if (n > TESTS_PER_MINUTE) throw new HttpError(429, 'RATE_LIMITED', '测试连接太频繁，请一分钟后再试');

  const b = parse(testBody, body);
  const box = new SecretBox(d.secretKey);
  const stored = async (id: string) => {
    const row = await d.db.llmProvider.findUnique({ where: { id } });
    if (!row) throw notFoundError('模型');
    return row;
  };
  /** 只包住解密：数据库错误照常抛出，不会被误报成「密钥无法解密」 */
  const decrypt = (row: LlmProviderRow): string | null => {
    try {
      return box.open(Buffer.from(row.apiKeyEnc, 'base64'));
    } catch {
      return null;
    }
  };
  const row = 'id' in b ? await stored(b.id) : b.draft.id ? await stored(b.draft.id) : null;
  const baseUrlToUse = 'id' in b ? (row as LlmProviderRow).baseUrl : parseProviderUrl(b.draft.baseUrl);
  const newKey = 'id' in b ? undefined : b.draft.apiKey;
  if (newKey === undefined && !row) throw new HttpError(400, 'VALIDATION', '请检查：密钥');
  // 沿用已保存的密钥时，地址必须与保存的一致：否则可以把密钥发到任意地址（安全审查）
  if (newKey === undefined && row && baseUrlToUse !== row.baseUrl) throw keyRequired();
  const apiKey = newKey ?? decrypt(row as LlmProviderRow);
  const host = new URL(baseUrlToUse).hostname;
  const record = async (result: { ok: boolean; ms: number; error?: string }) => {
    await writeAudit(d.db, { tenantId: null, actorType: 'OPERATOR', actorId: operatorId, action: 'platform.llm.test', targetType: 'LlmProvider', targetId: row?.id ?? 'draft', after: { host, ok: result.ok, ...(result.error ? { error: result.error } : {}) } });
    return result;
  };
  if (apiKey === null) return record({ ok: false, ms: 0, error: '已保存的密钥无法解密，请重新填写密钥' });
  const cfg: ProviderConfig = { name: row?.name ?? '测试', baseUrl: baseUrlToUse, model: 'id' in b ? (row as LlmProviderRow).model : b.draft.model, apiKey };

  const provider = (d.providerFactory ?? defaultProviderFactory)(cfg);
  const started = Date.now();
  try {
    await provider.complete(TEST_REQUEST);
    return record({ ok: true, ms: Date.now() - started });
  } catch (e) {
    const ms = Date.now() - started;
    if (e instanceof LlmError) return record({ ok: false, ms, error: TEST_ERRORS[e.code] });
    log('warn', 'admin.llm-test-failed', { error: e instanceof Error ? e.name : 'unknown' });
    return record({ ok: false, ms, error: '连接失败' });
  }
}
