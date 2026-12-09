-- Daily spin: profit-guarded coupons and one spin per visitor per day.
ALTER TABLE "Coupon" ADD COLUMN "profitGuard" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "SpinResult" (
    "id" TEXT NOT NULL,
    "visitorKey" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "percent" INTEGER NOT NULL,
    "couponCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpinResult_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpinResult_visitorKey_day_key" ON "SpinResult"("visitorKey", "day");
CREATE INDEX "SpinResult_ipHash_day_idx" ON "SpinResult"("ipHash", "day");
