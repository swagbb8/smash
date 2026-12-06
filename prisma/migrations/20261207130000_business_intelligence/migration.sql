-- AlterTable
ALTER TABLE "SupplierOrder" ADD COLUMN     "shippingCents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PricingPolicy" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "targetMarginRate" DOUBLE PRECISION NOT NULL DEFAULT 0.3,
    "paymentFeeRate" DOUBLE PRECISION NOT NULL DEFAULT 0.029,
    "paymentFeeFixedCents" INTEGER NOT NULL DEFAULT 30,
    "overheadRate" DOUBLE PRECISION NOT NULL DEFAULT 0.05,
    "advertisingRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "refundAllowanceRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "minProfitCents" INTEGER NOT NULL DEFAULT 300,
    "maxDeliveryDays" INTEGER NOT NULL DEFAULT 21,
    "freeShippingThresholdCents" INTEGER NOT NULL DEFAULT 5000,
    "priceChangeToleranceCents" INTEGER NOT NULL DEFAULT 50,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceChange" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "oldPriceCents" INTEGER NOT NULL,
    "newPriceCents" INTEGER NOT NULL,
    "supplierCostCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL,
    "floorApplied" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT 'COST_OR_FREIGHT_CHANGE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "recurring" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderProfit" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "estimatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "estRevenueCents" INTEGER NOT NULL,
    "estProductCostCents" INTEGER NOT NULL,
    "estShippingCents" INTEGER NOT NULL,
    "estPaymentFeeCents" INTEGER NOT NULL,
    "estRefundAllowanceCents" INTEGER NOT NULL,
    "estProfitCents" INTEGER,
    "estNote" TEXT,
    "stripeFeeCents" INTEGER,
    "stripeBalanceTxnId" TEXT,
    "stripeFeeRecordedAt" TIMESTAMP(3),

    CONSTRAINT "OrderProfit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PriceChange_variantId_createdAt_idx" ON "PriceChange"("variantId", "createdAt");

-- CreateIndex
CREATE INDEX "PriceChange_createdAt_idx" ON "PriceChange"("createdAt");

-- CreateIndex
CREATE INDEX "Expense_date_idx" ON "Expense"("date");

-- CreateIndex
CREATE UNIQUE INDEX "OrderProfit_orderId_key" ON "OrderProfit"("orderId");

-- AddForeignKey
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderProfit" ADD CONSTRAINT "OrderProfit_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

