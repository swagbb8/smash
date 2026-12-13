-- DropIndex

-- AlterTable

-- CreateTable
CREATE TABLE "BrandSettings" (
    "id" TEXT NOT NULL DEFAULT 'brand',
    "name" TEXT NOT NULL DEFAULT 'SMASH',
    "colors" JSONB NOT NULL DEFAULT '{}',
    "fonts" TEXT[],
    "slogans" TEXT[],
    "styleVersion" INTEGER NOT NULL DEFAULT 1,
    "styleApprovedAt" TIMESTAMP(3),
    "originalsPerDay" INTEGER NOT NULL DEFAULT 6,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandAsset" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "tone" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "widthPx" INTEGER NOT NULL,
    "heightPx" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'generated',
    "supplierRefs" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OriginalsJob" (
    "id" TEXT NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "styleVersion" INTEGER NOT NULL,
    "blueprintId" INTEGER NOT NULL,
    "providerId" INTEGER NOT NULL,
    "tone" TEXT NOT NULL,
    "assetSha" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'PLANNED',
    "externalProductId" TEXT,
    "productId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OriginalsJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BrandAsset_sha256_key" ON "BrandAsset"("sha256");

-- CreateIndex
CREATE INDEX "BrandAsset_key_tone_active_idx" ON "BrandAsset"("key", "tone", "active");

-- CreateIndex
CREATE INDEX "OriginalsJob_stage_idx" ON "OriginalsJob"("stage");

-- CreateIndex
CREATE UNIQUE INDEX "OriginalsJob_supplierCode_target_styleVersion_tone_key" ON "OriginalsJob"("supplierCode", "target", "styleVersion", "tone");

