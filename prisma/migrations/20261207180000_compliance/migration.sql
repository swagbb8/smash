-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "blurb" TEXT,
ADD COLUMN     "ingestibleKind" TEXT,
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "ageRestriction" INTEGER,
ADD COLUMN     "ageReviewed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "allergensDeclared" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "brandKey" TEXT,
ADD COLUMN     "caffeineDeclared" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "caffeineMg" INTEGER,
ADD COLUMN     "complianceCheckedAt" TIMESTAMP(3),
ADD COLUMN     "complianceReasons" JSONB,
ADD COLUMN     "complianceStatus" TEXT NOT NULL DEFAULT 'CLEARED',
ADD COLUMN     "countryOfOrigin" TEXT,
ADD COLUMN     "directions" TEXT,
ADD COLUMN     "disclaimerText" TEXT,
ADD COLUMN     "factsPanelUrl" TEXT,
ADD COLUMN     "importerName" TEXT,
ADD COLUMN     "ingestibleKind" TEXT,
ADD COLUMN     "ingredients" TEXT,
ADD COLUMN     "manufacturer" TEXT,
ADD COLUMN     "netQuantity" TEXT,
ADD COLUMN     "prop65Warning" TEXT,
ADD COLUMN     "quarantineReason" TEXT,
ADD COLUMN     "quarantinedAt" TIMESTAMP(3),
ADD COLUMN     "safetyWarnings" TEXT,
ADD COLUMN     "supplementFacts" JSONB,
ADD COLUMN     "taxCode" TEXT,
ADD COLUMN     "upc" TEXT;

-- AlterTable
ALTER TABLE "SupplierListing" ADD COLUMN     "supplierCategory" TEXT;

-- CreateTable
CREATE TABLE "CategoryMapping" (
    "id" TEXT NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceLabel" TEXT NOT NULL,
    "categoryId" TEXT,
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "seenCount" INTEGER NOT NULL DEFAULT 1,
    "sampleTitle" TEXT,
    "mappedBy" TEXT,
    "mappedAt" TIMESTAMP(3),
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CategoryMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceCase" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reasons" JSONB NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "note" TEXT,

    CONSTRAINT "ComplianceCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceOverride" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "ComplianceOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecallNotice" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "firm" TEXT,
    "productText" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "classification" TEXT,
    "status" TEXT,
    "upcs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "url" TEXT,
    "recalledAt" TIMESTAMP(3),
    "raw" JSONB,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecallNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecallMatch" (
    "id" TEXT NOT NULL,
    "noticeId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "matchedOn" TEXT[],
    "status" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "RecallMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceNotice" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "link" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "ComplianceNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CategoryMapping_categoryId_idx" ON "CategoryMapping"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryMapping_supplierCode_sourceKey_key" ON "CategoryMapping"("supplierCode", "sourceKey");

-- CreateIndex
CREATE INDEX "ComplianceCase_status_kind_idx" ON "ComplianceCase"("status", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ComplianceCase_productId_kind_key" ON "ComplianceCase"("productId", "kind");

-- CreateIndex
CREATE INDEX "ComplianceOverride_productId_ruleId_idx" ON "ComplianceOverride"("productId", "ruleId");

-- CreateIndex
CREATE INDEX "ComplianceOverride_createdAt_idx" ON "ComplianceOverride"("createdAt");

-- CreateIndex
CREATE INDEX "RecallNotice_recalledAt_idx" ON "RecallNotice"("recalledAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecallNotice_source_externalId_key" ON "RecallNotice"("source", "externalId");

-- CreateIndex
CREATE INDEX "RecallMatch_status_idx" ON "RecallMatch"("status");

-- CreateIndex
CREATE UNIQUE INDEX "RecallMatch_noticeId_productId_key" ON "RecallMatch"("noticeId", "productId");

-- CreateIndex
CREATE INDEX "ComplianceNotice_readAt_createdAt_idx" ON "ComplianceNotice"("readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Product_complianceStatus_idx" ON "Product"("complianceStatus");

-- CreateIndex
CREATE INDEX "Product_brandKey_idx" ON "Product"("brandKey");

-- CreateIndex
CREATE INDEX "Product_upc_idx" ON "Product"("upc");

-- AddForeignKey
ALTER TABLE "CategoryMapping" ADD CONSTRAINT "CategoryMapping_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceCase" ADD CONSTRAINT "ComplianceCase_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceOverride" ADD CONSTRAINT "ComplianceOverride_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecallMatch" ADD CONSTRAINT "RecallMatch_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "RecallNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecallMatch" ADD CONSTRAINT "RecallMatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill the normalised brand used by recall matching.
UPDATE "Product" SET "brandKey" = regexp_replace(lower("brand"), '[^a-z0-9]+', '', 'g') WHERE "brand" IS NOT NULL;
