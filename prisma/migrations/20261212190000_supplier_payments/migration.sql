CREATE TYPE "SupplierPaymentStatus" AS ENUM ('UNPAID', 'PAYING', 'PAID', 'AWAITING_FUNDS', 'MANUAL');
ALTER TABLE "SupplierOrder" ADD COLUMN "paymentRef" TEXT, ADD COLUMN "paymentStatus" "SupplierPaymentStatus", ADD COLUMN "paymentAttempts" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "paymentError" TEXT, ADD COLUMN "paidAt" TIMESTAMP(3);
ALTER TABLE "Supplier" ADD COLUMN "walletCents" INTEGER, ADD COLUMN "walletCheckedAt" TIMESTAMP(3);
ALTER TABLE "AutomationSettings" ADD COLUMN "autoPaySupplierOrders" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "supplierReserveCents" INTEGER NOT NULL DEFAULT 2000;
