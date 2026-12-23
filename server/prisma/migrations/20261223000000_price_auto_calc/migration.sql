-- 価格の自動計算(率は手打ち。CF は商品ごと、PL は行ごと)
ALTER TABLE "products" ADD COLUMN "price_mode" TEXT;
ALTER TABLE "products" ADD COLUMN "cost_rate" DOUBLE PRECISION;
ALTER TABLE "products" ADD COLUMN "selling_rate" DOUBLE PRECISION;
ALTER TABLE "products" ADD COLUMN "processing_fee" INTEGER;
ALTER TABLE "products" ADD COLUMN "channel_price_mode" TEXT;

ALTER TABLE "product_variations" ADD COLUMN "cost" INTEGER;
ALTER TABLE "product_variations" ADD COLUMN "selling_price" INTEGER;
ALTER TABLE "product_variations" ADD COLUMN "bulb_price" DOUBLE PRECISION;
ALTER TABLE "product_variations" ADD COLUMN "option1_price" INTEGER;
ALTER TABLE "product_variations" ADD COLUMN "option2_price" INTEGER;
ALTER TABLE "product_variations" ADD COLUMN "price_mode" TEXT;
ALTER TABLE "product_variations" ADD COLUMN "cost_rate" DOUBLE PRECISION;
ALTER TABLE "product_variations" ADD COLUMN "selling_rate" DOUBLE PRECISION;
ALTER TABLE "product_variations" ADD COLUMN "price_addon" INTEGER;

-- PL: 行ごとの仕入値・販売価格は、今まで商品に1つだけ持っていた(親の行の値)。親の行に写す(取込でほかの行も台帳の値で入る)
UPDATE "product_variations" v
SET "cost" = p."cost", "selling_price" = p."selling_price"
FROM "products" p
WHERE v."product_id" = p."id" AND v."is_representative" AND p."product_code" ~ '^[A-Z]+-[0-9]'
  AND v."cost" IS NULL AND v."selling_price" IS NULL;
