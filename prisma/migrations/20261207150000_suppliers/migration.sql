-- Resumable catalogue import cursor and extra connection state.
ALTER TABLE "Supplier" ADD COLUMN "importCursor" TEXT;
ALTER TABLE "Supplier" ADD COLUMN "importCursorAt" TIMESTAMP(3);
ALTER TABLE "Supplier" ADD COLUMN "lastTestOk" BOOLEAN;
