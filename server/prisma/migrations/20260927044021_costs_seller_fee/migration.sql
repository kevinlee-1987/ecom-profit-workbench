-- CreateTable
CREATE TABLE "SellerFeeConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT,
    "waybillPerOrder" DECIMAL(18,4),
    "packagingPerUnit" DECIMAL(18,4),
    "returnRecoveryRatio" DECIMAL(12,8),
    "effectiveFrom" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerFeeConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SellerFeeConfig_tenantId_storeId_productId_effectiveFrom_idx" ON "SellerFeeConfig"("tenantId", "storeId", "productId", "effectiveFrom");

-- 004 T035：手写约束
ALTER TABLE "SellerFeeConfig" ADD CONSTRAINT "SellerFeeConfig_store_default_complete"
  CHECK ("productId" IS NOT NULL OR ("waybillPerOrder" IS NOT NULL AND "packagingPerUnit" IS NOT NULL AND "returnRecoveryRatio" IS NOT NULL));
ALTER TABLE "SellerFeeConfig" ADD CONSTRAINT "SellerFeeConfig_ratio_range"
  CHECK ("returnRecoveryRatio" IS NULL OR ("returnRecoveryRatio" >= 0 AND "returnRecoveryRatio" <= 1));
ALTER TABLE "SellerFeeConfig" ADD CONSTRAINT "SellerFeeConfig_money_non_negative"
  CHECK (("waybillPerOrder" IS NULL OR "waybillPerOrder" >= 0) AND ("packagingPerUnit" IS NULL OR "packagingPerUnit" >= 0));
CREATE UNIQUE INDEX "SellerFeeConfig_store_default_unique"
  ON "SellerFeeConfig" ("tenantId", "storeId", "effectiveFrom") WHERE "productId" IS NULL;
CREATE UNIQUE INDEX "SellerFeeConfig_product_unique"
  ON "SellerFeeConfig" ("tenantId", "storeId", "productId", "effectiveFrom") WHERE "productId" IS NOT NULL;
