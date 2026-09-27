-- 003 T071 / 001 research R13：把 003 的运营方重新解析审计迁移到统一的 AuditLog，再删除旧表
INSERT INTO "AuditLog" ("id", "tenantId", "actorType", "actorId", "action", "targetType", "targetId", "after", "reason", "at")
SELECT "id", "tenantId", 'OPERATOR', "operator", 'operator.reparse', 'Store', "storeId",
       jsonb_build_object('kind', "kind"::text, 'from', to_char("from", 'YYYY-MM-DD'), 'to', to_char("to", 'YYYY-MM-DD'), 'jobId', "jobId"),
       "reason", "at"
FROM "AdminAuditLog";

-- DropTable
DROP TABLE "AdminAuditLog";
