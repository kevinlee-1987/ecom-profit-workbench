/**
 * 替身登记表（001 contracts/stub-replacements.md）。
 * 001 实现之前，会话、店铺绑定、配额、权限等接口用替身开发；每个替身在创建时登记到这里。
 * 生产环境启动时 assertNoStubsInProduction() 发现任何替身就直接报错退出，web 和 worker 都在启动第一步调用。
 */
const registered = new Set<string>();

export function registerStub(name: string): void {
  registered.add(name);
}

export function listStubs(): string[] {
  return [...registered].sort();
}

export function assertNoStubsInProduction(env: string | undefined = process.env.NODE_ENV): void {
  if (env === 'production' && registered.size > 0) {
    throw new Error(`生产环境不允许使用替身：${listStubs().join('、')}（见 001 contracts/stub-replacements.md）`);
  }
}

/** 仅供测试 */
export function clearStubRegistryForTest(): void {
  registered.clear();
}
