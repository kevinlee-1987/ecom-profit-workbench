-- CreateEnum
CREATE TYPE "CostImportStatus" AS ENUM ('PARSING', 'FORMAT_REJECTED', 'FAILED', 'PREVIEW_READY', 'COMMITTING', 'COMMITTED', 'STALE', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "CostImportBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "csvSheet" TEXT,
    "status" "CostImportStatus" NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "missingColumns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mode" TEXT,
    "createdBy" TEXT NOT NULL,
    "confirmedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "previewReadyAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "CostImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostImportRow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sheet" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "keyType" "CostKeyType",
    "keyValue" TEXT,
    "storeId" TEXT,
    "unitCost" DECIMAL(18,4),
    "effectiveFrom" DATE,
    "dateRule" TEXT,
    "action" TEXT NOT NULL,
    "targetRecordId" TEXT,
    "targetVersion" INTEGER,
    "previousUnitCost" DECIMAL(18,4),
    "errors" JSONB NOT NULL DEFAULT '[]',
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "productName" TEXT,
    "skuSpec" TEXT,

    CONSTRAINT "CostImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkuCatalog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "skuId" TEXT NOT NULL,
    "merchantCode" TEXT,
    "productName" TEXT,
    "skuSpec" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SkuCatalog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CostImportBatch_tenantId_createdAt_idx" ON "CostImportBatch"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "CostImportBatch_status_expiresAt_idx" ON "CostImportBatch"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "CostImportRow_tenantId_batchId_action_rowNumber_idx" ON "CostImportRow"("tenantId", "batchId", "action", "rowNumber");

-- CreateIndex
CREATE INDEX "SkuCatalog_tenantId_storeId_productId_idx" ON "SkuCatalog"("tenantId", "storeId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "SkuCatalog_tenantId_storeId_skuId_key" ON "SkuCatalog"("tenantId", "storeId", "skuId");

-- AddForeignKey
ALTER TABLE "CostImportRow" ADD CONSTRAINT "CostImportRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "CostImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
