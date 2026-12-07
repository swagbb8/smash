-- CreateTable
CREATE TABLE "IntegrationConfig" (
    "code" TEXT NOT NULL,
    "encryptedCredentials" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "mode" TEXT,
    "liveConfirmedAt" TIMESTAMP(3),
    "lastTestAt" TIMESTAMP(3),
    "lastTestMessage" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationConfig_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "SetupSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SetupSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "BusinessActivation" (
    "id" TEXT NOT NULL,
    "authorisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mode" TEXT NOT NULL,
    "liveRequested" BOOLEAN NOT NULL DEFAULT false,
    "snapshot" JSONB NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "BusinessActivation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErrorEvent" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "stack" TEXT,
    "context" JSONB,
    "count" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),

    CONSTRAINT "ErrorEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpsHeartbeat" (
    "name" TEXT NOT NULL,
    "beatAt" TIMESTAMP(3) NOT NULL,
    "meta" JSONB,

    CONSTRAINT "OpsHeartbeat_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "BackupRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "file" TEXT,
    "bytes" BIGINT,
    "sha256" TEXT,
    "detail" JSONB,

    CONSTRAINT "BackupRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BusinessActivation_authorisedAt_idx" ON "BusinessActivation"("authorisedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErrorEvent_fingerprint_key" ON "ErrorEvent"("fingerprint");

-- CreateIndex
CREATE INDEX "ErrorEvent_lastSeenAt_idx" ON "ErrorEvent"("lastSeenAt");

-- CreateIndex
CREATE INDEX "ErrorEvent_resolvedAt_idx" ON "ErrorEvent"("resolvedAt");

-- CreateIndex
CREATE INDEX "BackupRun_kind_finishedAt_idx" ON "BackupRun"("kind", "finishedAt");

