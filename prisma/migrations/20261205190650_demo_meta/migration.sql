-- CreateTable
CREATE TABLE "public"."DemoMeta" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "lastResetAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemoMeta_pkey" PRIMARY KEY ("id")
);
