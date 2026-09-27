/**
 * web 启动时的检查（003 T022、001 T002/T011）：登录配置不完整、或生产环境发现替身（店铺绑定、配额、权限等），直接启动失败。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { loadAuthConfig } = await import('@pdd-profit/server/auth/config.js');
  loadAuthConfig();
  if (process.env.NODE_ENV === 'production' && process.env.DEV_AUTH === '1') throw new Error('生产环境不能打开 DEV_AUTH');
  const { costDeps, ingestDeps, profitDeps } = await import('./lib/deps.js');
  const { assertNoStubsInProduction } = await import('@pdd-profit/server/shared/stubs.js');
  if (process.env.NODE_ENV === 'production') {
    ingestDeps();
    costDeps();
    profitDeps();
  }
  assertNoStubsInProduction();
}
