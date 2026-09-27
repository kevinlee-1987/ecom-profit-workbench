-- CreateEnum
CREATE TYPE "ProfitStatus" AS ENUM ('ESTIMATED', 'PENDING_SETTLEMENT', 'ACTUAL', 'REVERSED');

-- CreateEnum
CREATE TYPE "ProfitRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "StoreProfitState" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "activeRunId" TEXT NOT NULL,
    "rebuildingRunId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreProfitState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfitRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "rangeFrom" DATE,
    "rangeTo" DATE,
    "status" "ProfitRunStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ProfitRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderProfit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "skuId" TEXT NOT NULL,
    "merchantCode" TEXT,
    "status" "ProfitStatus" NOT NULL,
    "costMissing" BOOLEAN NOT NULL,
    "promoPending" BOOLEAN NOT NULL,
    "orderBizDate" DATE NOT NULL,
    "settlementBizDate" DATE,
    "income" DECIMAL(18,4) NOT NULL,
    "estimatedProfit" DECIMAL(18,4) NOT NULL,
    "actualProfit" DECIMAL(18,4),
    "platformSettlementNet" DECIMAL(18,4),
    "prePromoProfit" DECIMAL(18,4) NOT NULL,
    "calcVersion" INTEGER NOT NULL DEFAULT 1,
    "lastJobId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderProfit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderProfitComponent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderProfitId" TEXT NOT NULL,
    "feeKind" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "source" TEXT NOT NULL,
    "params" JSONB NOT NULL,

    CONSTRAINT "OrderProfitComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderProfitEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "fromStatus" "ProfitStatus",
    "toStatus" "ProfitStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "triggeredBy" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderProfitEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StoreProfitState_tenantId_storeId_key" ON "StoreProfitState"("tenantId", "storeId");

-- CreateIndex
CREATE INDEX "ProfitRun_tenantId_storeId_status_idx" ON "ProfitRun"("tenantId", "storeId", "status");

-- CreateIndex
CREATE INDEX "OrderProfit_tenantId_runId_storeId_orderBizDate_idx" ON "OrderProfit"("tenantId", "runId", "storeId", "orderBizDate");

-- CreateIndex
CREATE INDEX "OrderProfit_tenantId_runId_storeId_productId_orderBizDate_idx" ON "OrderProfit"("tenantId", "runId", "storeId", "productId", "orderBizDate");

-- CreateIndex
CREATE INDEX "OrderProfit_tenantId_runId_storeId_settlementBizDate_idx" ON "OrderProfit"("tenantId", "runId", "storeId", "settlementBizDate");

-- CreateIndex
CREATE INDEX "OrderProfit_tenantId_orderId_idx" ON "OrderProfit"("tenantId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderProfit_runId_orderId_key" ON "OrderProfit"("runId", "orderId");

-- CreateIndex
CREATE INDEX "OrderProfitComponent_tenantId_orderProfitId_idx" ON "OrderProfitComponent"("tenantId", "orderProfitId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderProfitComponent_orderProfitId_feeKind_basis_key" ON "OrderProfitComponent"("orderProfitId", "feeKind", "basis");

-- CreateIndex
CREATE INDEX "OrderProfitEvent_tenantId_orderId_at_idx" ON "OrderProfitEvent"("tenantId", "orderId", "at");

-- AddForeignKey
ALTER TABLE "OrderProfitComponent" ADD CONSTRAINT "OrderProfitComponent_orderProfitId_fkey" FOREIGN KEY ("orderProfitId") REFERENCES "OrderProfit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
