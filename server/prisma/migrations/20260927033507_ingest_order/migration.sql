-- CreateEnum
CREATE TYPE "RefundType" AS ENUM ('BEFORE_SHIP', 'REFUND_ONLY', 'RETURN_REFUND', 'PARTIAL');

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "orderedAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "receivedAtSource" TEXT,
    "productId" TEXT NOT NULL,
    "skuId" TEXT NOT NULL,
    "merchantCode" TEXT,
    "categoryId" TEXT,
    "productName" TEXT,
    "skuSpec" TEXT,
    "quantity" INTEGER NOT NULL,
    "sellerIncome" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "province" TEXT NOT NULL,
    "rawStatus" TEXT NOT NULL,
    "orderStatusUnrecognized" BOOLEAN NOT NULL DEFAULT false,
    "rawRefundStatus" TEXT,
    "refundType" "RefundType",
    "refundAmount" DECIMAL(18,4),
    "refundedAt" TIMESTAMP(3),
    "goodsReturned" BOOLEAN,
    "refundStatusUnrecognized" BOOLEAN NOT NULL DEFAULT false,
    "bizDate" DATE NOT NULL,
    "sourceBatchId" TEXT NOT NULL,
    "sourceExportedAt" TIMESTAMP(3) NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "orders_tenantId_storeId_bizDate_idx" ON "orders"("tenantId", "storeId", "bizDate");

-- CreateIndex
CREATE INDEX "orders_tenantId_merchantCode_orderedAt_idx" ON "orders"("tenantId", "merchantCode", "orderedAt");

-- CreateIndex
CREATE INDEX "orders_storeId_skuId_orderedAt_idx" ON "orders"("storeId", "skuId", "orderedAt");

-- CreateIndex
CREATE INDEX "orders_storeId_productId_orderedAt_idx" ON "orders"("storeId", "productId", "orderedAt");

-- CreateIndex
CREATE UNIQUE INDEX "orders_storeId_orderNo_key" ON "orders"("storeId", "orderNo");
