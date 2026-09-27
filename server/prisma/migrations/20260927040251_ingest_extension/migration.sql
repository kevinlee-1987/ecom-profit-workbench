-- CreateTable
CREATE TABLE "PromoRealtimeSnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "bizDate" DATE NOT NULL,
    "planName" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "spend" DECIMAL(18,4) NOT NULL,
    "gmv" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromoRealtimeSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtensionErrorReport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT,
    "kind" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "pluginVersion" TEXT NOT NULL,
    "adapterVersion" TEXT NOT NULL,
    "pageMarker" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ExtensionErrorReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncRoundSummary" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "pluginVersion" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "items" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncRoundSummary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PromoRealtimeSnapshot_tenantId_storeId_bizDate_idx" ON "PromoRealtimeSnapshot"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE UNIQUE INDEX "PromoRealtimeSnapshot_tenantId_storeId_planId_bizDate_key" ON "PromoRealtimeSnapshot"("tenantId", "storeId", "planId", "bizDate");

-- CreateIndex
CREATE INDEX "ExtensionErrorReport_windowStart_idx" ON "ExtensionErrorReport"("windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "ExtensionErrorReport_tenantId_kind_step_code_pluginVersion__key" ON "ExtensionErrorReport"("tenantId", "kind", "step", "code", "pluginVersion", "windowStart");

-- CreateIndex
CREATE INDEX "SyncRoundSummary_storeId_startedAt_idx" ON "SyncRoundSummary"("storeId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncRoundSummary_tenantId_roundId_key" ON "SyncRoundSummary"("tenantId", "roundId");
