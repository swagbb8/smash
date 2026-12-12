-- AlterTable
ALTER TABLE "JournalEntry" ADD COLUMN IF NOT EXISTS "availabilityPostedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "availableOn" TIMESTAMP(3);
