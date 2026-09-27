import { sendTest } from '@pdd-profit/server/push/services/config.service.js';
import { pushDeps } from '../../../../lib/deps.js';
import { withUser } from '../../../../lib/route-context.js';

export const runtime = 'nodejs';

/** POST /api/push/test —— 同步发送一条测试消息，返回 {ok, error?}；每个租户每分钟最多 3 次，超出 429 */
export const POST = withUser('push.configure', async (_request, who) => Response.json(await sendTest(pushDeps(), who.scope)));
