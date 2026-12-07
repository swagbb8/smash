-- CreateTable
CREATE TABLE "SupplierJobState" (
    "job" TEXT NOT NULL,
    "supplier" TEXT NOT NULL,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "deadLetteredAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastSuccessAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierJobState_pkey" PRIMARY KEY ("job","supplier")
);
