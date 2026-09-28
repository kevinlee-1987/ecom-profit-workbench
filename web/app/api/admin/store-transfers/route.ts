import { isPlatform } from '@pdd-profit/server/platforms/index.js';
import { approveTransferByOperator } from '@pdd-profit/server/tenancy/store.js';
import { z } from 'zod';
import { authDeps } from '../../../../lib/deps.js';
import { errorResponse, readJsonLimited } from '../../../../lib/http.js';
import { withOperator } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

const body = z.object({ platform: z.string().refine(isPlatform), platformStoreId: z.string().min(1).max(64), toTenantId: z.string().min(1).max(64), reason: z.string().trim().min(1).max(200) });

/** POST /api/admin/store-transfers — {platform, platformStoreId, toTenantId, reason}：冷却期内的转移由运营方批准 */
export const POST = withOperator(async (request, operatorId) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  const p = body.safeParse(read.body);
  if (!p.success) return errorResponse(400, 'VALIDATION', '参数不完整');
  return Response.json(await approveTransferByOperator(authDeps(), operatorId, p.data));
});
