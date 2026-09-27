-- CreateTable
CREATE TABLE "FeeRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "storeId" TEXT,
    "categoryId" TEXT,
    "feeKind" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "value" DECIMAL(18,8) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeeRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnallocatedPromo" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "bizDate" DATE NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "UnallocatedPromo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfitDaily" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "productId" TEXT,
    "bizDate" DATE NOT NULL,
    "dateBasis" TEXT NOT NULL,
    "orderCount" INTEGER NOT NULL,
    "costMissingCount" INTEGER NOT NULL,
    "income" DECIMAL(18,4) NOT NULL,
    "estimatedProfit" DECIMAL(18,4) NOT NULL,
    "actualProfit" DECIMAL(18,4) NOT NULL,
    "combinedProfit" DECIMAL(18,4) NOT NULL,
    "settledOrderCount" INTEGER NOT NULL,
    "settledIncome" DECIMAL(18,4) NOT NULL,
    "promoPendingCount" INTEGER NOT NULL,
    "costedIncome" DECIMAL(18,4) NOT NULL,
    "costCoverage" DECIMAL(12,8),
    "byFeeKind" JSONB NOT NULL,

    CONSTRAINT "ProfitDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductBreakeven" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "asOfDate" DATE NOT NULL,
    "income" DECIMAL(18,4) NOT NULL,
    "prePromoProfit" DECIMAL(18,4) NOT NULL,
    "prePromoMargin" DECIMAL(12,8),
    "breakevenRoi" DECIMAL(18,8),
    "flag" TEXT NOT NULL,
    "effectiveWindowDays" INTEGER NOT NULL,
    "skuDetail" JSONB NOT NULL,

    CONSTRAINT "ProductBreakeven_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanProfitability" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "planName" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "asOfDate" DATE NOT NULL,
    "spend" DECIMAL(18,4) NOT NULL,
    "gmv" DECIMAL(18,4) NOT NULL,
    "actualRoi" DECIMAL(18,8),
    "breakevenRoi" DECIMAL(18,8),
    "verdict" TEXT NOT NULL,
    "estimatedLoss" DECIMAL(18,4),
    "suggestedMinRoi" DECIMAL(18,2),
    "lossWithoutPromo" BOOLEAN NOT NULL,
    "lossPer100" DECIMAL(18,4),
    "productDetail" JSONB NOT NULL,

    CONSTRAINT "PlanProfitability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnmatchedBillFlow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "billFlowId" TEXT NOT NULL,
    "feeKind" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "bizDate" DATE NOT NULL,

    CONSTRAINT "UnmatchedBillFlow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FeeRule_tenantId_platform_feeKind_idx" ON "FeeRule"("tenantId", "platform", "feeKind");

-- CreateIndex
CREATE UNIQUE INDEX "UnallocatedPromo_tenantId_storeId_productId_bizDate_key" ON "UnallocatedPromo"("tenantId", "storeId", "productId", "bizDate");

-- CreateIndex
CREATE INDEX "ProfitDaily_tenantId_runId_dateBasis_bizDate_idx" ON "ProfitDaily"("tenantId", "runId", "dateBasis", "bizDate");

-- CreateIndex
CREATE INDEX "ProfitDaily_tenantId_runId_dateBasis_productId_bizDate_idx" ON "ProfitDaily"("tenantId", "runId", "dateBasis", "productId", "bizDate");

-- CreateIndex
CREATE INDEX "ProfitDaily_tenantId_runId_storeId_dateBasis_bizDate_idx" ON "ProfitDaily"("tenantId", "runId", "storeId", "dateBasis", "bizDate");

-- CreateIndex
CREATE INDEX "ProductBreakeven_tenantId_runId_storeId_windowDays_idx" ON "ProductBreakeven"("tenantId", "runId", "storeId", "windowDays");

-- CreateIndex
CREATE INDEX "PlanProfitability_tenantId_runId_storeId_windowDays_idx" ON "PlanProfitability"("tenantId", "runId", "storeId", "windowDays");

-- CreateIndex
CREATE INDEX "UnmatchedBillFlow_tenantId_storeId_bizDate_idx" ON "UnmatchedBillFlow"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE UNIQUE INDEX "UnmatchedBillFlow_tenantId_billFlowId_key" ON "UnmatchedBillFlow"("tenantId", "billFlowId");
