import { deleteProduct, putProduct } from '@pdd-profit/server/costs/services/seller-fee.service.js';
import { costDeps } from '../../../../../lib/deps.js';
import { errorResponse, readJsonLimited, toResponse } from '../../../../../lib/http.js';
import { withUser } from '../../../../../lib/route-context.js';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ productId: string }> };

/** PUT /api/seller-fee/products/:productId — 商品覆盖；没传的字段沿用上一行，传 null 表示沿用店铺默认值 */
export const PUT = withUser<Ctx>('sellerFee.write', async (request, who, ctx) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  try {
    const { productId } = await ctx.params;
    return Response.json(await putProduct(costDeps(), who, productId, read.body));
  } catch (e) {
    return toResponse(e);
  }
});

/** DELETE /api/seller-fee/products/:productId?storeId=&expectedVersion= */
export const DELETE = withUser<Ctx>('sellerFee.write', async (request, who, ctx) => {
  const q = new URL(request.url).searchParams;
  const storeId = q.get('storeId');
  if (!storeId) return errorResponse(400, 'VALIDATION', '缺少 storeId');
  try {
    const { productId } = await ctx.params;
    await deleteProduct(costDeps(), who, productId, storeId, Number(q.get('expectedVersion')));
    return new Response(null, { status: 204 });
  } catch (e) {
    return toResponse(e);
  }
});
