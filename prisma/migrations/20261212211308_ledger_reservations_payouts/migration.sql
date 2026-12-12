-- CreateEnum
CREATE TYPE "CheckoutReservationStatus" AS ENUM ('ACTIVE', 'CONVERTED', 'RELEASED');

-- CreateEnum
CREATE TYPE "LedgerMode" AS ENUM ('TEST', 'LIVE');

-- CreateEnum
CREATE TYPE "PayoutFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "OwnerPayoutKind" AS ENUM ('STRIPE_PAYOUT', 'MANUAL_DISTRIBUTION');

-- CreateEnum
CREATE TYPE "OwnerPayoutStatus" AS ENUM ('REQUESTED', 'PENDING', 'IN_TRANSIT', 'PAID', 'FAILED', 'CANCELED');

-- AlterEnum
ALTER TYPE "SupplierPaymentStatus" ADD VALUE 'VOID';

-- AlterTable
ALTER TABLE "SupplierOrder" ADD COLUMN     "paymentEscalatedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CheckoutReservation" (
    "id" TEXT NOT NULL,
    "checkoutKey" TEXT NOT NULL,
    "visitorId" TEXT,
    "customerId" TEXT,
    "supplierId" TEXT NOT NULL,
    "supplierCostCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "status" "CheckoutReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "stripeSessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "CheckoutReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "mode" "LedgerMode" NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "memo" TEXT NOT NULL,
    "orderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "debitCents" INTEGER NOT NULL DEFAULT 0,
    "creditCents" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerSyncState" (
    "key" TEXT NOT NULL,
    "lastCreated" INTEGER NOT NULL DEFAULT 0,
    "resumeAfter" TEXT,
    "pageHighCreated" INTEGER NOT NULL DEFAULT 0,
    "syncedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "diffPendingCents" INTEGER,
    "diffAvailableCents" INTEGER,
    "unmatched" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LedgerSyncState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PayoutSettings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "frequency" "PayoutFrequency" NOT NULL DEFAULT 'WEEKLY',
    "minPayoutCents" INTEGER NOT NULL DEFAULT 2500,
    "maxPayoutCents" INTEGER NOT NULL DEFAULT 50000,
    "minRetainedCents" INTEGER NOT NULL DEFAULT 10000,
    "distributePct" INTEGER NOT NULL DEFAULT 50,
    "monthlyOperatingCents" INTEGER NOT NULL DEFAULT 0,
    "authorizedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerPayout" (
    "id" TEXT NOT NULL,
    "mode" "LedgerMode" NOT NULL,
    "kind" "OwnerPayoutKind" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "OwnerPayoutStatus" NOT NULL DEFAULT 'REQUESTED',
    "idempotencyKey" TEXT NOT NULL,
    "stripePayoutId" TEXT,
    "arrivalDate" TIMESTAMP(3),
    "failureMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerPayout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CheckoutReservation_status_expiresAt_idx" ON "CheckoutReservation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "CheckoutReservation_stripeSessionId_idx" ON "CheckoutReservation"("stripeSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutReservation_checkoutKey_supplierId_key" ON "CheckoutReservation"("checkoutKey", "supplierId");

-- CreateIndex
CREATE INDEX "JournalEntry_mode_occurredAt_idx" ON "JournalEntry"("mode", "occurredAt");

-- CreateIndex
CREATE INDEX "JournalEntry_orderId_idx" ON "JournalEntry"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_mode_source_externalId_key" ON "JournalEntry"("mode", "source", "externalId");

-- CreateIndex
CREATE INDEX "JournalLine_account_idx" ON "JournalLine"("account");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerPayout_idempotencyKey_key" ON "OwnerPayout"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerPayout_stripePayoutId_key" ON "OwnerPayout"("stripePayoutId");

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
