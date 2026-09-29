import { isPlatform, platforms } from '@pdd-profit/server/platforms/index.js';
import { approveTransferByOperator } from '@pdd-profit/server/tenancy/store.js';
import { z } from 'zod';
import { authDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({ platform: z.string().refine(isPlatform), platformStoreId: z.string().min(1).max(64), toTenantId: z.string().min(1).max(64), reason: z.string().trim().min(1).max(200) });

/** GET /api/admin/store-transfers — 转移店铺时可选的平台（来自平台注册表，009）：天猫店属于淘宝平台 */
export const GET = withOperator(async () =>
  Response.json({ platforms: platforms().map((d) => ({ value: d.platform, label: d.shopTypes.length > 0 ? d.shopTypes.map((t) => t.label).join(' / ') : d.label })) }),
);

/** POST /api/admin/store-transfers — {platform, platformStoreId, toTenantId, reason}：冷却期内的转移由运营方批准 */
export const POST = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '参数不完整');
  return Response.json(await approveTransferByOperator(authDeps(), operatorId, p.data));
});
