-- AlterEnum
ALTER TYPE "SupplierPaymentStatus" ADD VALUE 'SUPPLIER_AUTOPAY';

-- AlterTable
ALTER TABLE "AutomationSettings" ADD COLUMN     "cjAutoPaySource" TEXT NOT NULL DEFAULT 'WALLET',
ADD COLUMN     "cjPaymentPath" TEXT NOT NULL DEFAULT 'SMASH_WALLET',
ADD COLUMN     "maxFundingWaitDays" INTEGER NOT NULL DEFAULT 7;

-- AlterTable
ALTER TABLE "SupplierOrder" ADD COLUMN     "cartQueuedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "FinanceConnection" (
    "code" TEXT NOT NULL,
    "encryptedCredentials" TEXT,
    "accountId" TEXT,
    "accountName" TEXT,
    "availableCents" INTEGER,
    "checkedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinanceConnection_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "IssuingCard" (
    "id" TEXT NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "perAuthCents" INTEGER NOT NULL,
    "dailyCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IssuingCard_pkey" PRIMARY KEY ("id")
);


