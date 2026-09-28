import { describe, expect, it } from 'vitest';
import { guardedLookup, isBlockedIp, parseProviderUrl, type Resolver } from '../../../src/admin-config/url-guard.js';

/** 008 T003（research R4）：模型接口地址只许公网 https 域名；连接时按解析出的 IP 拦截内网与保留地址 */
describe('parseProviderUrl', () => {
  it('接受公网 https 域名，可带路径；去掉末尾斜杠', () => {
    expect(parseProviderUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1');
    expect(parseProviderUrl(' https://dashscope.aliyuncs.com/compatible-mode/v1/ ')).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(parseProviderUrl('https://API.Example.com')).toBe('https://api.example.com');
  });

  it('拒绝 http、IP 字面量、localhost、单标签主机名、内部域名后缀、端口、用户名密码、#、查询串和过长的地址', () => {
    for (const bad of [
      'http://api.deepseek.com/v1',
      'https://10.0.0.1/v1',
      'https://8.8.8.8/v1',
      'https://[::1]/v1',
      'https://[2001:4860::8888]/v1',
      'https://localhost/v1',
      'https://foo.localhost/v1',
      'https://intranet/v1',
      'https://llm.local/v1',
      'https://llm.internal/v1',
      'https://api.example.com:8443/v1',
      'https://api.example.com:443/v1',
      'https://user:pass@api.example.com/v1',
      'https://api.example.com/v1#x',
      'https://api.example.com/v1?key=1',
      `https://api.example.com/${'a'.repeat(300)}`,
      'ftp://api.example.com',
      'not a url',
      '',
    ]) {
      expect(() => parseProviderUrl(bad), bad).toThrow(expect.objectContaining({ status: 400, code: 'URL_NOT_ALLOWED' }));
    }
  });
});

describe('isBlockedIp', () => {
  it('内网、回环、链路本地、运营商 NAT、组播和保留地址都拦截', () => {
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '240.0.0.1', '255.255.255.255', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1']) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it('公网地址放行', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2001:4860::8888', '::ffff:8.8.8.8']) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });
});

describe('guardedLookup', () => {
  const lookupWith = (resolver: Resolver, all: boolean) =>
    new Promise<unknown>((resolve, reject) => {
      guardedLookup(resolver)('api.example.com', { all }, (err, address) => (err ? reject(err) : resolve(address)));
    });

  it('解析结果全是公网地址时放行（all 与单地址两种回调形式）', async () => {
    const resolver: Resolver = async () => [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860::8888', family: 6 }];
    await expect(lookupWith(resolver, true)).resolves.toEqual([{ address: '8.8.8.8', family: 4 }, { address: '2001:4860::8888', family: 6 }]);
    await expect(lookupWith(resolver, false)).resolves.toBe('8.8.8.8');
  });

  it('只要有一个内网地址就报 URL_BLOCKED（防止 DNS 重绑定）', async () => {
    const resolver: Resolver = async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }];
    await expect(lookupWith(resolver, true)).rejects.toMatchObject({ code: 'URL_BLOCKED' });
  });

  it('解析失败原样返回错误', async () => {
    const resolver: Resolver = async () => {
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    };
    await expect(lookupWith(resolver, true)).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });
});
