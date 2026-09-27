-- CreateEnum
CREATE TYPE "CostKeyType" AS ENUM ('MERCHANT_CODE', 'SKU_ID', 'PRODUCT_ID');

-- CreateEnum
CREATE TYPE "ChangeEntity" AS ENUM ('COST', 'SELLER_FEE');

-- CreateEnum
CREATE TYPE "ChangeAction" AS ENUM ('CREATE', 'UPDATE', 'DELETE');

-- CreateEnum
CREATE TYPE "ChangeSource" AS ENUM ('IMPORT', 'ONLINE');

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "emittedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "keyType" "CostKeyType" NOT NULL,
    "keyValue" TEXT NOT NULL,
    "storeId" TEXT,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "effectiveFrom" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostChangeLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entity" "ChangeEntity" NOT NULL,
    "entityId" TEXT,
    "action" "ChangeAction" NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "actorUserId" TEXT NOT NULL,
    "source" "ChangeSource" NOT NULL,
    "importBatchId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostChangeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutboxEvent_emittedAt_nextAttemptAt_idx" ON "OutboxEvent"("emittedAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "CostRecord_tenantId_storeId_idx" ON "CostRecord"("tenantId", "storeId");

-- CreateIndex
CREATE INDEX "CostChangeLog_tenantId_entity_entityId_at_idx" ON "CostChangeLog"("tenantId", "entity", "entityId", "at");

-- 004 T006：手写约束（Prisma schema 无法表达）
ALTER TABLE "CostRecord" ADD CONSTRAINT "CostRecord_store_required_for_sku_product"
  CHECK ("keyType" = 'MERCHANT_CODE' OR "storeId" IS NOT NULL);
ALTER TABLE "CostRecord" ADD CONSTRAINT "CostRecord_unit_cost_non_negative" CHECK ("unitCost" >= 0);
ALTER TABLE "CostRecord" ADD CONSTRAINT "CostRecord_key_value_not_blank" CHECK (btrim("keyValue") <> '');

-- 同键、同范围、同生效日期只能有一条（FR-002）；共用记录 storeId 为空，拆成两个部分唯一索引
CREATE UNIQUE INDEX "CostRecord_shared_unique"
  ON "CostRecord" ("tenantId", "keyType", "keyValue", "effectiveFrom") WHERE "storeId" IS NULL;
CREATE UNIQUE INDEX "CostRecord_store_unique"
  ON "CostRecord" ("tenantId", "storeId", "keyType", "keyValue", "effectiveFrom") WHERE "storeId" IS NOT NULL;

-- 005 按键取成本
CREATE INDEX "CostRecord_key_lookup" ON "CostRecord" ("tenantId", "keyType", "keyValue", "effectiveFrom" DESC);
