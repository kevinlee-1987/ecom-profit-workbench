/**
 * web 启动时的检查（003 T022）：生产环境一旦发现替身（会话、店铺绑定、配额等），直接启动失败。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  await import('./lib/session.js');
  const { ingestDeps } = await import('./lib/deps.js');
  const { assertNoStubsInProduction } = await import('@pdd-profit/server/shared/stubs.js');
  if (process.env.NODE_ENV === 'production') ingestDeps();
  assertNoStubsInProduction();
}
