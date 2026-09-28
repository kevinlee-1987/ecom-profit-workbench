import { browser } from 'wxt/browser';
import { pageFetch, TransportNetworkError, type PageApi, type PageFetchResult } from './transport';

/**
 * PageTransport 的浏览器实现：tabs.create（不需要 tabs 权限）+ scripting.executeScript（world: MAIN）。
 * 标签页不激活、不抢焦点；用完立即关闭。
 */
export const browserPageApi: PageApi = {
  async createTab(url) {
    const tab = await browser.tabs.create({ url, active: false });
    if (tab.id === undefined) throw new TransportNetworkError('无法打开后台页面');
    return tab.id;
  },
  waitComplete(tabId, timeoutMs) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        browser.tabs.onUpdated.removeListener(listener);
        reject(new TransportNetworkError('页面加载超时'));
      }, timeoutMs);
      const listener = (id: number, info: { status?: string }) => {
        if (id !== tabId || info.status !== 'complete') return;
        clearTimeout(timer);
        browser.tabs.onUpdated.removeListener(listener);
        resolve();
      };
      browser.tabs.onUpdated.addListener(listener);
    });
  },
  async run(tabId, args) {
    const [r] = await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: pageFetch, args });
    return r?.result as PageFetchResult | undefined;
  },
  async removeTab(tabId) {
    await browser.tabs.remove(tabId);
  },
};
