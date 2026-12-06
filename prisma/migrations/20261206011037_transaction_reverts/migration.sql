-- AlterTable
ALTER TABLE "public"."Transaction" ADD COLUMN     "revertsId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_revertsId_key" ON "public"."Transaction"("revertsId");

-- AddForeignKey
ALTER TABLE "public"."Transaction" ADD CONSTRAINT "Transaction_revertsId_fkey" FOREIGN KEY ("revertsId") REFERENCES "public"."Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

