-- CreateEnum
CREATE TYPE "FundingMode" AS ENUM ('SELF_FUNDING', 'FUNDED_AUTOMATIC', 'MANUAL');

-- AlterTable
ALTER TABLE "AutomationSettings" ADD COLUMN     "fundedFloatApprovedAt" TIMESTAMP(3),
ADD COLUMN     "fundedFloatCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fundingMode" "FundingMode" NOT NULL DEFAULT 'SELF_FUNDING',
ADD COLUMN     "supplierCardSource" TEXT NOT NULL DEFAULT 'BUSINESS_DEBIT';


