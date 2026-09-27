-- CreateEnum
CREATE TYPE "DiagnosisTrigger" AS ENUM ('MANUAL', 'WEEKLY_AUTO');

-- CreateEnum
CREATE TYPE "DiagnosisStatus" AS ENUM ('QUEUED', 'GATHERING', 'WRITING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "PushType" AS ENUM ('REPORT', 'DAILY', 'NOTICE_TRANSFER', 'NOTICE_QUOTA', 'NOTICE_SYNC_PAUSED', 'NOTICE_SYNC_STALE', 'TEST');

-- CreateEnum
CREATE TYPE "PushStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "DiagnosisRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "trigger" "DiagnosisTrigger" NOT NULL,
    "requestedBy" TEXT,
    "storeIds" TEXT[],
    "periodFrom" DATE NOT NULL,
    "periodTo" DATE NOT NULL,
    "compareFrom" DATE,
    "compareTo" DATE,
    "isoWeek" TEXT,
    "status" "DiagnosisStatus" NOT NULL,
    "generator" TEXT,
    "templateReason" TEXT,
    "provider" TEXT,
    "charged" BOOLEAN NOT NULL DEFAULT false,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "aliasMap" JSONB NOT NULL DEFAULT '{}',
    "report" JSONB,
    "validationLog" JSONB NOT NULL DEFAULT '[]',
    "rebuildingStoreIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "DiagnosisRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "webhookCipher" BYTEA NOT NULL,
    "webhookMasked" TEXT NOT NULL,
    "enabledReport" BOOLEAN NOT NULL DEFAULT true,
    "enabledDaily" BOOLEAN NOT NULL DEFAULT true,
    "enabledWeeklyAuto" BOOLEAN NOT NULL DEFAULT true,
    "enabledNotice" BOOLEAN NOT NULL DEFAULT true,
    "lastTestAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastSendAt" TIMESTAMP(3),
    "lastSendOk" BOOLEAN,
    "lastError" TEXT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "PushConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "type" "PushType" NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "refId" TEXT,
    "content" TEXT NOT NULL,
    "status" "PushStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "PushMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncStaleNotice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "IngestKind" NOT NULL,
    "staleSince" TIMESTAMP(3) NOT NULL,
    "notifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "SyncStaleNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DiagnosisRun_tenantId_createdAt_idx" ON "DiagnosisRun"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "PushConfig_tenantId_key" ON "PushConfig"("tenantId");

-- CreateIndex
CREATE INDEX "PushMessage_tenantId_createdAt_idx" ON "PushMessage"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushMessage_tenantId_dedupeKey_key" ON "PushMessage"("tenantId", "dedupeKey");

-- CreateIndex
CREATE INDEX "SyncStaleNotice_tenantId_resolvedAt_idx" ON "SyncStaleNotice"("tenantId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncStaleNotice_tenantId_storeId_kind_staleSince_key" ON "SyncStaleNotice"("tenantId", "storeId", "kind", "staleSince");

-- 同一租户同时只有一个进行中的体检（007 FR-011）
CREATE UNIQUE INDEX "DiagnosisRun_one_active_per_tenant" ON "DiagnosisRun"("tenantId") WHERE "status" IN ('QUEUED', 'GATHERING', 'WRITING');

-- 每周自动体检同一周只执行一次（007 FR-018a）
CREATE UNIQUE INDEX "DiagnosisRun_weekly_once" ON "DiagnosisRun"("tenantId", "isoWeek") WHERE "trigger" = 'WEEKLY_AUTO';
