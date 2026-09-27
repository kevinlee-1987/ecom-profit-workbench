import { deleteConfig, getConfig, saveConfig } from '@pdd-profit/server/push/services/config.service.js';
import { pushDeps } from '../../../../lib/deps.js';
import { readJsonLimited } from '../../../../lib/http.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** GET /api/push/config —— 是否已配置、脱敏地址、四个开关、最近结果；任何角色都拿不到完整地址（SC-006） */
export const GET = withUser('push.read', async (_request, who) => Response.json(await getConfig(pushDeps(), who.scope)));

/** PUT /api/push/config —— {webhookUrl?, enabled?, expectedVersion?}；地址不合法 400，版本冲突 409；响应只含脱敏地址 */
export const PUT = withUser('push.configure', async (request, who) => {
  const read = await readJsonLimited(request, 4 * 1024);
  if (!read.ok) return read.response;
  return Response.json(await saveConfig(pushDeps(), who.scope, who.userId, read.body));
});

/** DELETE /api/push/config —— 删除 Webhook，未发送的消息一并取消 */
export const DELETE = withUser('push.configure', async (_request, who) => {
  await deleteConfig(pushDeps(), who.scope);
  return new Response(null, { status: 204 });
});
