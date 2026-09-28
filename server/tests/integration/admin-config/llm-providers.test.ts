import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createProvider, listProviders, removeProvider, reorderProviders, updateProvider } from '../../../src/admin-config/llm-providers.service.js';
import { maskSecret } from '../../../src/admin-config/mask.js';
import { closeShared } from '../auth/helpers.js';
import { adminDeps, KEY_A, KEY_B, OP, resetLlmConfig } from '../../fixtures/admin-config/helpers.js';

beforeEach(resetLlmConfig);
afterAll(async () => {
  await resetLlmConfig();
  await closeShared();
});

const deepseek = (expectedVersion: number, over: Record<string, unknown> = {}) => ({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', apiKey: KEY_A, enabled: true, expectedVersion, reason: '接入默认模型', ...over });
const qwen = (expectedVersion: number) => ({ name: 'Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', apiKey: KEY_B, enabled: true, expectedVersion, reason: '接入备用模型' });

/** 008 T009：模型配置的增删改、排序、并发、确认与审计 */
describe('模型配置（008 US1）', () => {
  it('新增、修改、删除、排序；列表只返回脱敏密钥；不带 apiKey 保留原密钥，带则替换', async () => {
    const d = adminDeps();
    expect(await listProviders(d)).toMatchObject({ source: 'ENV', version: 0, items: [], env: [{ name: 'deepseek-env', hasKey: true }] });

    const a = await createProvider(d, OP, deepseek(0));
    expect(a.version).toBe(1);
    expect(a.item).toMatchObject({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKeyMasked: maskSecret(KEY_A), position: 0, enabled: true });
    expect(a.item).not.toHaveProperty('apiKeyEnc');
    const b = await createProvider(d, OP, qwen(1));
    expect(b.item.position).toBe(1);
    const list = await listProviders(d);
    expect(list).toMatchObject({ source: 'DB', version: 2 });
    expect(list.items.map((i) => i.name)).toEqual(['DeepSeek', 'Qwen']);
    for (const i of list.items) expect(i).not.toHaveProperty('apiKeyEnc');

    await reorderProviders(d, OP, { ids: [b.item.id, a.item.id], expectedVersion: 2, reason: '换默认模型' });
    expect((await listProviders(d)).items.map((i) => [i.name, i.position])).toEqual([
      ['Qwen', 0],
      ['DeepSeek', 1],
    ]);
    await expect(reorderProviders(d, OP, { ids: [a.item.id], expectedVersion: 3, reason: '缺一个' })).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });

    const before = await d.db.llmProvider.findUniqueOrThrow({ where: { id: a.item.id } });
    await updateProvider(d, OP, a.item.id, { model: 'deepseek-reasoner', expectedVersion: 3, reason: '换模型版本' });
    const kept = await d.db.llmProvider.findUniqueOrThrow({ where: { id: a.item.id } });
    expect(kept).toMatchObject({ model: 'deepseek-reasoner', apiKeyEnc: before.apiKeyEnc });
    const upd = await updateProvider(d, OP, a.item.id, { apiKey: KEY_B, expectedVersion: 4, reason: '轮换密钥' });
    expect(upd.item.apiKeyMasked).toBe(maskSecret(KEY_B));
    expect((await d.db.llmProvider.findUniqueOrThrow({ where: { id: a.item.id } })).apiKeyEnc).not.toBe(before.apiKeyEnc);

    // 数据库里只有密文和脱敏值
    const raw = JSON.stringify(await d.db.llmProvider.findMany());
    expect(raw).not.toContain(KEY_A);
    expect(raw).not.toContain(KEY_B);

    await removeProvider(d, OP, a.item.id, { expectedVersion: 5, reason: '下线' });
    expect((await listProviders(d)).items.map((i) => [i.name, i.position])).toEqual([['Qwen', 0]]);
  });

  it('名称重复 409；版本过期 409；地址不合法 400；未知 id 404；失败不改变版本号', async () => {
    const d = adminDeps();
    const a = await createProvider(d, OP, deepseek(0));
    await expect(createProvider(d, OP, deepseek(1))).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
    await expect(createProvider(d, OP, qwen(0))).rejects.toMatchObject({ status: 409, code: 'CONFIG_CONFLICT' });
    await expect(createProvider(d, OP, deepseek(1, { name: 'X', baseUrl: 'https://10.0.0.1/v1' }))).rejects.toMatchObject({ status: 400, code: 'URL_NOT_ALLOWED' });
    await expect(updateProvider(d, OP, a.item.id, { baseUrl: 'http://api.deepseek.com/v1', expectedVersion: 1, reason: 'x' })).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    await expect(updateProvider(d, OP, 'no-such-id', { model: 'm', expectedVersion: 1, reason: 'x' })).rejects.toMatchObject({ status: 404 });
    // 安全审查：改地址必须同时重新填写密钥，否则下一次体检会把原密钥发到新地址
    await expect(updateProvider(d, OP, a.item.id, { baseUrl: 'https://attacker.example.com/v1', expectedVersion: 1, reason: 'x' })).rejects.toMatchObject({ status: 400, code: 'KEY_REQUIRED' });
    await expect(updateProvider(d, OP, a.item.id, { baseUrl: 'https://api.deepseek.com/v1/', expectedVersion: 1, reason: '规范化后地址不变' })).resolves.toMatchObject({ version: 2 });
    await expect(createProvider(d, OP, { ...qwen(1), reason: '' })).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    expect((await listProviders(d)).version).toBe(2);
  });

  it('操作后没有启用的模型：未确认时 409 NEEDS_CONFIRM 且不保存，确认后保存；此后不再退回环境变量', async () => {
    const d = adminDeps();
    await expect(createProvider(d, OP, deepseek(0, { enabled: false }))).rejects.toMatchObject({ status: 409, code: 'NEEDS_CONFIRM' });
    expect(await listProviders(d)).toMatchObject({ source: 'ENV', version: 0 });
    const a = await createProvider(d, OP, deepseek(0));
    await expect(updateProvider(d, OP, a.item.id, { enabled: false, expectedVersion: 1, reason: '暂停' })).rejects.toMatchObject({ status: 409, code: 'NEEDS_CONFIRM' });
    expect((await listProviders(d)).items[0]?.enabled).toBe(true);
    await updateProvider(d, OP, a.item.id, { enabled: false, expectedVersion: 1, reason: '暂停', confirmNoProvider: true });
    await expect(removeProvider(d, OP, a.item.id, { expectedVersion: 2, reason: '删除' })).rejects.toMatchObject({ code: 'NEEDS_CONFIRM' });
    await removeProvider(d, OP, a.item.id, { expectedVersion: 2, reason: '删除', confirmNoProvider: true });
    expect(await listProviders(d)).toMatchObject({ source: 'DB', version: 3, items: [] });
  });

  it('每个写操作写一条 platform.llm.update 审计：平台级、带原因和前后值；密钥只记「已设置 / 已更换」', async () => {
    const d = adminDeps();
    const a = await createProvider(d, OP, deepseek(0));
    await updateProvider(d, OP, a.item.id, { apiKey: KEY_B, expectedVersion: 1, reason: '轮换密钥' });
    const b = await createProvider(d, OP, qwen(2));
    await reorderProviders(d, OP, { ids: [b.item.id, a.item.id], expectedVersion: 3, reason: '换默认' });
    await removeProvider(d, OP, b.item.id, { expectedVersion: 4, reason: '下线' });
    const logs = await d.db.auditLog.findMany({ where: { actorId: OP, action: 'platform.llm.update' }, orderBy: { at: 'asc' } });
    expect(logs.map((l) => [l.tenantId, l.actorType, l.targetType, l.reason])).toEqual([
      [null, 'OPERATOR', 'LlmProvider', '接入默认模型'],
      [null, 'OPERATOR', 'LlmProvider', '轮换密钥'],
      [null, 'OPERATOR', 'LlmProvider', '接入备用模型'],
      [null, 'OPERATOR', 'LlmProvider', '换默认'],
      [null, 'OPERATOR', 'LlmProvider', '下线'],
    ]);
    expect(logs[0]?.after).toMatchObject({ op: 'create', name: 'DeepSeek', apiKey: '已设置' });
    expect(logs[1]?.after).toMatchObject({ op: 'update', apiKey: '已更换' });
    expect(logs[3]).toMatchObject({ targetId: 'order', after: { op: 'reorder', order: ['Qwen', 'DeepSeek'] } });
    expect(logs[4]?.before).toMatchObject({ name: 'Qwen' });
    const text = JSON.stringify(logs);
    expect(text).not.toContain(KEY_A);
    expect(text).not.toContain(KEY_B);
    await d.db.auditLog.deleteMany({ where: { actorId: OP } });
  });
});
