ALTER TABLE "AutomationAlert" ADD COLUMN "severity" TEXT NOT NULL DEFAULT 'warning',
ADD COLUMN "notifyOwner" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "emailedAt" TIMESTAMP(3);
CREATE INDEX "AutomationAlert_severity_resolvedAt_idx" ON "AutomationAlert"("severity", "resolvedAt");
