-- AlterTable
ALTER TABLE "products" ADD COLUMN     "reserve_end_at" TIMESTAMP(3),
ADD COLUMN     "reserve_start_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "amazon_asins" (
    "id" SERIAL NOT NULL,
    "account" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "product_id_value" TEXT,
    "product_id_type" TEXT,
    "fulfillment_channel" TEXT,
    "duplicated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "amazon_asins_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "amazon_asins_account_sku_key" ON "amazon_asins"("account", "sku");
