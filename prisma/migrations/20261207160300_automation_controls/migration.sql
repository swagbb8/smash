-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'AWAITING_APPROVAL' BEFORE 'CANCELLED';

-- AlterTable
ALTER TABLE "SupplierReliability" ADD COLUMN "scorePct" INTEGER,
ADD COLUMN "apiCalls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "apiErrors" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lateShipments" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "outOfStockAfterSale" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "computedAt" TIMESTAMP(3),
ADD COLUMN "suspendedAt" TIMESTAMP(3),
ADD COLUMN "suspendedReason" TEXT,
ADD COLUMN "overrideAt" TIMESTAMP(3),
ADD COLUMN "overrideNote" TEXT;

ALTER TABLE "RateWindow" ADD COLUMN "errors" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "AutomationSettings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "maxSupplierSpendPerDayCents" INTEGER NOT NULL DEFAULT 10000,
    "maxSpendPerOrderCents" INTEGER NOT NULL DEFAULT 5000,
    "maxOrdersPerHour" INTEGER NOT NULL DEFAULT 5,
    "maxPriceChangePct" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "maxNewProductsPerDay" INTEGER NOT NULL DEFAULT 500,
    "jobEnabled" JSONB NOT NULL DEFAULT '{}',
    "supplierSuspendBelowScore" INTEGER NOT NULL DEFAULT 60,
    "supplierMinSample" INTEGER NOT NULL DEFAULT 5,
    "lateShipmentDays" INTEGER NOT NULL DEFAULT 5,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrderApproval" (
    "orderId" TEXT NOT NULL,
    "limit" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "heldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    CONSTRAINT "OrderApproval_pkey" PRIMARY KEY ("orderId")
);

CREATE TABLE "ProductHold" (
    "productId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'unprofitable',
    "reason" TEXT NOT NULL,
    "detail" JSONB,
    "hiddenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductHold_pkey" PRIMARY KEY ("productId")
);

CREATE TABLE "ImportProgress" (
    "supplier" TEXT NOT NULL,
    "passStartedAt" TIMESTAMP(3),
    "passScanned" INTEGER NOT NULL DEFAULT 0,
    "passActiveMs" INTEGER NOT NULL DEFAULT 0,
    "lastRunAt" TIMESTAMP(3),
    "lastRunScanned" INTEGER NOT NULL DEFAULT 0,
    "lastRunMs" INTEGER NOT NULL DEFAULT 0,
    "totalReported" INTEGER,
    "lastPassRatePerMin" DOUBLE PRECISION,
    "lastPassCompletedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ImportProgress_pkey" PRIMARY KEY ("supplier")
);
