-- 文件级去重（003 research R6）：只约束插件上传、且已成功入库的批次；重新解析产生的子批次不受约束。
CREATE UNIQUE INDEX "IngestBatch_success_fingerprint_key"
  ON "IngestBatch" ("tenantId", "storeId", "kind", "fileSha256")
  WHERE "status" IN ('SUCCEEDED', 'PARTIAL') AND "triggeredBy" = 'PLUGIN';
