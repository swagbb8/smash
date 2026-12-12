-- CreateEnum
CREATE TYPE "SupplierFundingType" AS ENUM ('PREPAID_MANUAL_TOPUP', 'PREPAID_AUTOMATIC_TOPUP', 'CARD_AUTO_BILLING', 'INVOICE_TERMS', 'CONNECTED_ACCOUNT', 'MANUAL_PAYMENT', 'UNSUPPORTED');

-- AlterEnum
ALTER TYPE "SupplierPaymentStatus" ADD VALUE 'PAYMENT_UNKNOWN';

-- AlterTable
ALTER TABLE "AutomationSettings" ADD COLUMN     "walletMaxAgeMinutes" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "fundingType" "SupplierFundingType" NOT NULL DEFAULT 'MANUAL_PAYMENT';

-- AlterTable
ALTER TABLE "SupplierOrder" ADD COLUMN     "paymentReservedAt" TIMESTAMP(3),
ADD COLUMN     "paymentUnknownAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "FulfillmentAssignment" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "supplierOrderId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "externalVariantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCostCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FulfillmentAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FulfillmentAssignment_supplierOrderId_idx" ON "FulfillmentAssignment"("supplierOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentAssignment_orderItemId_supplierOrderId_key" ON "FulfillmentAssignment"("orderItemId", "supplierOrderId");

-- AddForeignKey
ALTER TABLE "FulfillmentAssignment" ADD CONSTRAINT "FulfillmentAssignment_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentAssignment" ADD CONSTRAINT "FulfillmentAssignment_supplierOrderId_fkey" FOREIGN KEY ("supplierOrderId") REFERENCES "SupplierOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentAssignment" ADD CONSTRAINT "FulfillmentAssignment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CJ is paid from a prepaid wallet the owner tops up by hand (no top-up API).
UPDATE "Supplier" SET "fundingType" = 'PREPAID_MANUAL_TOPUP' WHERE "code" = 'cj';
