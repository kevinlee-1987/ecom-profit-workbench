import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { AdapterError, safeMarker } from '../../src/core/adapter';
import { api, ApiError, NotLoggedInError, setApiFetch } from '../../src/core/api-client';
import { report, reportRound } from '../../src/core/errors-report';
import { currentConfig, isKindDisabled, isUploadBlocked, refreshRemoteConfig } from '../../src/core/remote-config';
import { compareVersion } from '../../src/core/version';
import { getLocal, setLocal } from '../../src/storage/local';
import { DEFAULT_REMOTE_CONFIG } from '../../src/storage/types';

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const login = () => setLocal('auth', { deviceToken: 'dev-token', obtainedAt: '2026-09-28T00:00:00Z' });

afterEach(() => setApiFetch((i, init) => fetch(i, init)));

/** 002 T012：服务端接口调用 */
describe('api-client', () => {
  it('带设备令牌；错误响应解析为 ApiError（code、message、extra）', async () => {
    await login();
    const f = vi.fn(async () => json(409, { error: { code: 'BOUND_TO_OTHER_TENANT', message: '已被其他账号绑定', canTransfer: true } }));
    setApiFetch(f);
    const e = await api.bindStore({ platform: 'PDD', platformStoreId: 'P1', storeName: '店' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: 'BOUND_TO_OTHER_TENANT', extra: { canTransfer: true } });
    expect(f).toHaveBeenCalledWith(expect.stringMatching(/\/api\/stores\/bind$/), expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer dev-token' }) }));
  });

  it('没有令牌时不发请求；401 时清空令牌', async () => {
    const f = vi.fn(async () => json(401, { error: { code: 'UNAUTHORIZED', message: '请先登录' } }));
    setApiFetch(f);
    await expect(api.listStores()).rejects.toBeInstanceOf(NotLoggedInError);
    expect(f).not.toHaveBeenCalled();
    await login();
    await expect(api.listStores()).rejects.toBeInstanceOf(NotLoggedInError);
    expect(await getLocal('auth')).toBeNull();
  });

  it('上传用 multipart：字段在前、文件在后', async () => {
    await login();
    let form: FormData | null = null;
    setApiFetch(async (_u, init) => ((form = init.body as FormData), json(202, { batchId: 'b1', status: 'RECEIVED' })));
    const fields = { platform: 'PDD', storeId: 's1', kind: 'ORDER', rangeFrom: '2026-09-01', rangeTo: '2026-09-02', downloadedAt: '2026-09-28T00:00:00Z', platformStoreId: 'P1', pluginVersion: '0.1.0' };
    await expect(api.upload(fields, { bytes: new TextEncoder().encode('a').buffer, name: 'order.csv', type: 'text/csv' })).resolves.toEqual({ batchId: 'b1', status: 'RECEIVED' });
    expect([...(form as unknown as FormData).keys()]).toEqual([...Object.keys(fields), 'file']);
  });
});

/** 002 T013：远程配置 */
describe('remote-config', () => {
  it('6 小时内不重复请求；失败时沿用上次；版本低于 minVersion 时停止上传；可以停用某一类', async () => {
    await login();
    const cfg = { ...DEFAULT_REMOTE_CONFIG, minVersion: '0.2.0', disabledKinds: ['PROMO:SCENE', 'PRODUCT'] };
    const f = vi.fn(async () => json(200, cfg));
    setApiFetch(f);
    const t0 = new Date('2026-09-28T00:00:00Z');
    expect(await refreshRemoteConfig(t0)).toEqual(cfg);
    await refreshRemoteConfig(new Date(t0.getTime() + 5 * 3_600_000));
    expect(f).toHaveBeenCalledTimes(1);
    setApiFetch(async () => json(500, {}));
    expect(await refreshRemoteConfig(new Date(t0.getTime() + 7 * 3_600_000))).toEqual(cfg);
    expect(await currentConfig()).toEqual(cfg);

    expect(isUploadBlocked(cfg, '0.1.9')).toBe(true);
    expect(isUploadBlocked(cfg, '0.2.0')).toBe(false);
    expect(isKindDisabled(cfg, 'PDD', 'PROMO', 'SCENE')).toBe(true);
    expect(isKindDisabled(cfg, 'PDD', 'PROMO', 'SEARCH')).toBe(false);
    expect(isKindDisabled(cfg, 'PDD', 'PRODUCT')).toBe(true);
    expect([compareVersion('0.10.0', '0.9.9') > 0, compareVersion('1.0', '1.0.0') === 0]).toEqual([true, true]);
  });
});

/** 002 T014：错误上报 */
describe('errors-report', () => {
  it('只上报类别、步骤、错误码、版本和合法的 pageMarker；不合法的 pageMarker 改为 invalid', async () => {
    await login();
    fakeBrowser.runtime.getManifest = () => ({ manifest_version: 3, name: 't', version: '0.1.0' });
    const bodies: unknown[] = [];
    setApiFetch(async (_u, init) => (bodies.push(JSON.parse(String(init.body))), new Response(null, { status: 204 })));
    await report({ platform: 'PDD', storeId: 's1', kind: 'ORDER', step: 'DOWNLOADING', code: 'ENTRY_CHANGED', pageMarker: '/api/export/:id' }, 'mock-1');
    await report({ platform: 'TAOBAO', kind: 'BILL', step: 'STRIPPING', code: 'SELF_CHECK_FAILED', pageMarker: '张三 13912345678' }, 'mock-1');
    expect(bodies).toEqual([
      { platform: 'PDD', storeId: 's1', kind: 'ORDER', step: 'DOWNLOADING', code: 'ENTRY_CHANGED', pluginVersion: '0.1.0', adapterVersion: 'mock-1', pageMarker: '/api/export/:id' },
      { platform: 'TAOBAO', kind: 'BILL', step: 'STRIPPING', code: 'SELF_CHECK_FAILED', pluginVersion: '0.1.0', adapterVersion: 'mock-1', pageMarker: 'invalid' },
    ]);
    expect(new AdapterError('NETWORK', 'DOWNLOADING', 'a b').pageMarker).toBe('invalid');
    expect(safeMarker('x'.repeat(201))).toBe('invalid');

    await reportRound({ storeId: 's1', roundId: 'r1', purpose: 'MANUAL', startedAt: '2026-09-28T00:00:00Z', finishedAt: '2026-09-28T00:05:00Z', items: [{ kind: 'ORDER', outcome: 'DONE' }] });
    expect(bodies.at(-1)).toMatchObject({ roundId: 'r1', pluginVersion: '0.1.0', items: [{ kind: 'ORDER', outcome: 'DONE' }] });
    // 上报失败不抛错
    setApiFetch(async () => {
      throw new TypeError('offline');
    });
    await expect(report({ platform: 'PDD', kind: 'ORDER', step: 'QUEUED', code: 'NETWORK', pageMarker: '/x' }, 'mock-1')).resolves.toBeUndefined();
  });
});
