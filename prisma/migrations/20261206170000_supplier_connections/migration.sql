-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "autoSyncMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "availableProductCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "connectionStatus" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
ADD COLUMN     "encryptedCredentials" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'API',
ADD COLUMN     "lastImportAt" TIMESTAMP(3),
ADD COLUMN     "lastImportSummary" TEXT,
ADD COLUMN     "lastSyncAt" TIMESTAMP(3),
ADD COLUMN     "lastTestAt" TIMESTAMP(3),
ADD COLUMN     "lastTestMessage" TEXT;

