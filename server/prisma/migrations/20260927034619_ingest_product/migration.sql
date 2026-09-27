-- CreateTable
CREATE TABLE "product_daily" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "bizDate" DATE NOT NULL,
    "visitors" INTEGER NOT NULL,
    "orderBuyers" INTEGER NOT NULL,
    "paidBuyers" INTEGER NOT NULL,
    "paidUnits" INTEGER NOT NULL,
    "paidAmount" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "sourceBatchId" TEXT NOT NULL,
    "sourceExportedAt" TIMESTAMP(3) NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_daily_tenantId_storeId_bizDate_idx" ON "product_daily"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE UNIQUE INDEX "product_daily_storeId_productId_bizDate_key" ON "product_daily"("storeId", "productId", "bizDate");
