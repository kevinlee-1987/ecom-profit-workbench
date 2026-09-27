-- CreateEnum
CREATE TYPE "IngestKind" AS ENUM ('ORDER', 'BILL', 'PROMO', 'PRODUCT');

-- CreateEnum
CREATE TYPE "IngestStatus" AS ENUM ('RECEIVED', 'SCANNING', 'PARSING', 'SUCCEEDED', 'PARTIAL', 'FORMAT_MISMATCH', 'REJECTED_PII', 'REJECTED_STORE_MISMATCH', 'UNREADABLE', 'FAILED', 'DUPLICATE', 'REJECTED_QUOTA');

-- CreateEnum
CREATE TYPE "TriggeredBy" AS ENUM ('PLUGIN', 'REPARSE');

-- CreateEnum
CREATE TYPE "ExportedAtSource" AS ENUM ('FILE', 'PLUGIN');

-- CreateTable
CREATE TABLE "IngestBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'PDD',
    "kind" "IngestKind" NOT NULL,
    "subKind" TEXT,
    "status" "IngestStatus" NOT NULL,
    "triggeredBy" "TriggeredBy" NOT NULL DEFAULT 'PLUGIN',
    "parentBatchId" TEXT,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "exportedAt" TIMESTAMP(3) NOT NULL,
    "exportedAtSource" "ExportedAtSource" NOT NULL,
    "coverageFrom" DATE,
    "coverageTo" DATE,
    "rangeFrom" DATE NOT NULL,
    "rangeTo" DATE NOT NULL,
    "rawObjectKey" TEXT,
    "rawPurgedAt" TIMESTAMP(3),
    "ruleVersion" TEXT,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "okCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "unknownColumns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "storeIdInReport" TEXT,
    "pluginVersion" TEXT NOT NULL,
    "platformStoreIdReported" TEXT NOT NULL,
    "failure" JSONB,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "eventEmittedAt" TIMESTAMP(3),

    CONSTRAINT "IngestBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestRowError" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "field" TEXT NOT NULL,
    "rawValue" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "IngestRowError_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncStatus" (
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "IngestKind" NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastSuccessBatchId" TEXT,
    "lastBatchId" TEXT NOT NULL,
    "lastResult" "IngestStatus" NOT NULL,
    "lastCount" INTEGER NOT NULL DEFAULT 0,
    "lastFailure" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncStatus_pkey" PRIMARY KEY ("tenantId","storeId","kind")
);

-- CreateIndex
CREATE INDEX "IngestBatch_tenantId_storeId_kind_receivedAt_idx" ON "IngestBatch"("tenantId", "storeId", "kind", "receivedAt");

-- CreateIndex
CREATE INDEX "IngestBatch_tenantId_status_eventEmittedAt_idx" ON "IngestBatch"("tenantId", "status", "eventEmittedAt");

-- CreateIndex
CREATE INDEX "IngestRowError_tenantId_batchId_rowNumber_idx" ON "IngestRowError"("tenantId", "batchId", "rowNumber");

-- AddForeignKey
ALTER TABLE "IngestRowError" ADD CONSTRAINT "IngestRowError_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "IngestBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
