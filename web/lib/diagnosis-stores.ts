/** 体检报告的店铺列表（009）：店铺来自不止一个平台（或店铺类型）时，店名后面标出平台 */
export function storeList(stores: ReadonlyArray<{ name: string; platformLabel: string }> | undefined, names: readonly string[] | undefined): string {
  if (!stores) return (names ?? []).join('、');
  const multi = new Set(stores.map((s) => s.platformLabel)).size > 1;
  return stores.map((s) => (multi && s.platformLabel ? `${s.name}（${s.platformLabel}）` : s.name)).join('、');
}
