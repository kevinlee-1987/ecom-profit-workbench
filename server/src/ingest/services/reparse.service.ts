import { z } from 'zod';
import { writeAudit } from '../../shared/audit.js';
import { jobId } from '../../shared/job-id.js';
import type { IngestDeps } from '../deps.js';
import { INGEST_JOB_OPTIONS } from '../jobs/queue.js';
import { UploadError } from './upload.service.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '必须是 YYYY-MM-DD');
const MAX_DAYS = 400; // 原始文件保存 13 个月

export const reparseRequest = z
  .object({
    storeId: z.string().min(1).max(64),
    kind: z.enum(['ORDER', 'BILL', 'PROMO', 'PRODUCT']),
    from: date,
    to: date,
    reason: z.string().trim().min(1).max(500),
  })
  .strict()
  .superRefine((r, ctx) => {
    const days = (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000;
    if (!(days >= 0)) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to 不能早于 from' });
    if (days > MAX_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: `范围不能超过 ${MAX_DAYS} 天` });
  });

/**
 * 运营方发起重新解析（003 T057）。请求里不带 tenantId：按 storeId 反查所属租户（宪章原则 II）；
 * 每次调用写一条审计记录（001 统一的 AuditLog，action = operator.reparse）；不计租户配额（research R9）。
 * 同一店铺同一类报表排队中的重新解析只保留一个（jobId = reparse|storeId|kind，完成后释放）。
 */
export async function requestReparse(
  deps: Pick<IngestDeps, 'db' | 'queue' | 'stores'>,
  operator: string,
  body: unknown,
): Promise<{ reparseJobId: string }> {
  const parsed = reparseRequest.safeParse(body);
  if (!parsed.success) throw new UploadError(400, 'VALIDATION', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；'));
  const r = parsed.data;
  const tenantId = await deps.stores.ownerOfStore(r.storeId);
  if (!tenantId) throw new UploadError(404, 'NOT_FOUND', '店铺不存在');

  const id = jobId('reparse', r.storeId, r.kind);
  await writeAudit(deps.db, {
    tenantId,
    actorType: 'OPERATOR',
    actorId: operator,
    action: 'operator.reparse',
    targetType: 'Store',
    targetId: r.storeId,
    after: { kind: r.kind, from: r.from, to: r.to, jobId: id },
    reason: r.reason,
  });
  await deps.queue.add(
    'ingest.reparse',
    { tenantId, storeId: r.storeId, kind: r.kind, from: r.from, to: r.to, reason: r.reason },
    { ...INGEST_JOB_OPTIONS, jobId: id, removeOnComplete: true, removeOnFail: true },
  );
  return { reparseJobId: id };
}
