/**
 * 各平台适配器需要访问的域名，写进 manifest 的 host_permissions（002 research R12、contracts/platform-adapter.md 约束 2）。
 * 【M0 确认】拼多多商家后台、推广后台的具体子域名要用真实店铺确认后填写，不能凭猜测（宪章 2.0.0 原则 VI）。
 * 在那之前生产构建不访问任何平台域名；开发和 e2e 构建另加模拟后台（wxt.config.ts）。
 */
export const PDD_HOSTS: readonly string[] = [];

export const ADAPTER_HOSTS: readonly string[] = [...PDD_HOSTS];
