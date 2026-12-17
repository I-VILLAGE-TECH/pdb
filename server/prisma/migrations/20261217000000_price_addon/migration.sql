-- 販売価格の加算額(CF)。台帳 AT 列の式から取り込む
ALTER TABLE "products" ADD COLUMN "price_addon" INTEGER;
