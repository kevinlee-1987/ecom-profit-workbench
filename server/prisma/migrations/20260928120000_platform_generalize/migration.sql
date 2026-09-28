-- 009 平台通用化：店铺类型、子订单号、费率按店铺类型覆盖、批次店铺类型、错误上报按平台（specs/009-taobao-platform/data-model.md §A）
-- 由 prisma migrate diff 生成（schema 对 schema）；手写的部分唯一索引 Store_active_unique 不受影响

-- DropIndex
DROP INDEX "orders_storeId_orderNo_key";

-- DropIndex
DROP INDEX "ExtensionErrorReport_tenantId_kind_step_code_pluginVersion__key";

-- DropIndex
DROP INDEX "FeeRule_tenantId_platform_feeKind_idx";

-- AlterTable
ALTER TABLE "IngestBatch" ADD COLUMN     "shopType" TEXT,
ALTER COLUMN "platform" DROP DEFAULT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "lineNo" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "ExtensionErrorReport" ADD COLUMN     "platform" TEXT NOT NULL DEFAULT 'PDD';

-- AlterTable
ALTER TABLE "OrderProfit" ADD COLUMN     "lineNo" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "FeeRule" ADD COLUMN     "shopType" TEXT;

-- AlterTable
ALTER TABLE "Store" ADD COLUMN     "shopType" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "orders_storeId_orderNo_lineNo_key" ON "orders"("storeId", "orderNo", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "ExtensionErrorReport_tenantId_platform_kind_step_code_plugi_key" ON "ExtensionErrorReport"("tenantId", "platform", "kind", "step", "code", "pluginVersion", "windowStart");

-- CreateIndex
CREATE INDEX "FeeRule_tenantId_platform_shopType_feeKind_idx" ON "FeeRule"("tenantId", "platform", "shopType", "feeKind");

