-- CreateTable
CREATE TABLE "bill_flows" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "flowNo" TEXT NOT NULL,
    "orderNo" TEXT,
    "rawType" TEXT NOT NULL,
    "rawTypeUnrecognized" BOOLEAN NOT NULL DEFAULT false,
    "amount" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "bizDate" DATE NOT NULL,
    "sourceBatchId" TEXT NOT NULL,
    "sourceExportedAt" TIMESTAMP(3) NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bill_flows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_daily" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "planName" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "bizDate" DATE NOT NULL,
    "spend" DECIMAL(18,4) NOT NULL,
    "gmv" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "sourceBatchId" TEXT NOT NULL,
    "sourceExportedAt" TIMESTAMP(3) NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bill_flows_tenantId_storeId_bizDate_idx" ON "bill_flows"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE INDEX "bill_flows_storeId_orderNo_idx" ON "bill_flows"("storeId", "orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "bill_flows_storeId_flowNo_key" ON "bill_flows"("storeId", "flowNo");

-- CreateIndex
CREATE INDEX "promo_daily_tenantId_storeId_bizDate_idx" ON "promo_daily"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE UNIQUE INDEX "promo_daily_storeId_planId_productId_bizDate_key" ON "promo_daily"("storeId", "planId", "productId", "bizDate");
