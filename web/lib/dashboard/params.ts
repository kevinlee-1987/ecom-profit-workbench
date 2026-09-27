import { HttpError } from '@pdd-profit/server/shared/http-error.js';

/** 按单店查询的接口（订单、差异、SKU 下钻）必须带 storeId；店铺归属已在 openDashboard 中校验 */
export function requireStoreId(request: Request): string {
  const id = new URL(request.url).searchParams.get('storeId');
  if (!id) throw new HttpError(400, 'VALIDATION', '缺少 storeId');
  return id;
}

export function optionalParam(request: Request, key: string): string | undefined {
  return new URL(request.url).searchParams.get(key) || undefined;
}
