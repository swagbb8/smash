CREATE TABLE "PickList" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "slugs" TEXT[],
    "visitorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PickList_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PickList_code_key" ON "PickList"("code");
CREATE INDEX "PickList_visitorId_createdAt_idx" ON "PickList"("visitorId", "createdAt");
