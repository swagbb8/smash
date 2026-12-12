-- CreateEnum
CREATE TYPE "PayoutDestinationKind" AS ENUM ('BUSINESS_BANK', 'PERSONAL');

-- AlterTable
ALTER TABLE "AutomationSettings" ADD COLUMN     "walletTargetCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "JournalEntry" ADD COLUMN     "category" TEXT,
ADD COLUMN     "externalRef" TEXT;

-- AlterTable
ALTER TABLE "LedgerSyncState" ADD COLUMN     "missingOrders" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "OwnerPayout" ADD COLUMN     "destinationKind" "PayoutDestinationKind" NOT NULL DEFAULT 'BUSINESS_BANK',
ADD COLUMN     "ledgerPostedAt" TIMESTAMP(3),
ADD COLUMN     "reversedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PayoutSettings" ADD COLUMN     "authorizedAccountId" TEXT,
ADD COLUMN     "authorizedDestination" TEXT,
ADD COLUMN     "authorizedMode" "LedgerMode",
ADD COLUMN     "businessBankLabel" TEXT,
ADD COLUMN     "personalAccountLabel" TEXT,
ADD COLUMN     "stripePayoutGoesTo" "PayoutDestinationKind" NOT NULL DEFAULT 'BUSINESS_BANK';

-- CreateTable
CREATE TABLE "LedgerReviewItem" (
    "id" TEXT NOT NULL,
    "mode" "LedgerMode" NOT NULL,
    "externalId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "LedgerReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LedgerReviewItem_mode_externalId_key" ON "LedgerReviewItem"("mode", "externalId");

