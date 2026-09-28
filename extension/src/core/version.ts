import { browser } from 'wxt/browser';

/** 插件版本（manifest.version，x.y.z）；上传、错误上报、同步轮次都带上 */
export function pluginVersion(): string {
  return browser.runtime.getManifest().version;
}

/** 语义化版本比较：a < b 返回负数 */
export function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
