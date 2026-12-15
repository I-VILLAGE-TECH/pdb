-- products.extra(取込時に未マッピングの列を退避していた JSON)をやめ、値を通常のカラムに移してから削除する。
-- 出力用の写し(specRows・amazonCells など)は出力が通常のカラムから読むようになったため移さない
-- (台帳の行の写し ledger_rows.cells に取込時の値が残っている)。

-- AlterTable
ALTER TABLE "products"
ADD COLUMN     "catalog" TEXT,
ADD COLUMN     "dena_price" INTEGER,
ADD COLUMN     "eol_date_text" TEXT,
ADD COLUMN     "internal_keywords_auto" TEXT,
ADD COLUMN     "internal_keywords_manual" TEXT,
ADD COLUMN     "new_reg_date_text" TEXT,
ADD COLUMN     "published_date_text" TEXT,
ADD COLUMN     "series_name" TEXT,
ADD COLUMN     "shopserve_model" TEXT,
ADD COLUMN     "single_flag" TEXT,
ADD COLUMN     "work_date_text" TEXT,
ADD COLUMN     "yahoo_rakuten_published" TEXT;

-- 台帳にあり出力では使っていない項目
UPDATE "products" SET
  "internal_keywords_auto"   = "extra"->>'autoKeywords',
  "internal_keywords_manual" = "extra"->>'manualKeywords',
  "shopserve_model"          = "extra"->>'shopserveModel',
  "yahoo_rakuten_published"  = "extra"->>'yahooRakutenPublished',
  "catalog"                  = "extra"->>'catalog',
  "dena_price"               = round(("extra"->>'denaPrice')::numeric)::integer,
  "single_flag"              = "extra"->>'singleFlag',
  "series_name"              = "extra"->>'series',
  "work_date_text"           = "extra"->'ledgerDateTexts'->>'workDate',
  "new_reg_date_text"        = "extra"->'ledgerDateTexts'->>'newRegDate',
  "published_date_text"      = "extra"->'ledgerDateTexts'->>'publishedDate',
  "eol_date_text"            = "extra"->'ledgerDateTexts'->>'eolDate'
WHERE "extra" IS NOT NULL;

-- PL の商品単位の値(以前は scripts/backfill-variation-columns.ts で移していたもの。写しが残っている商品だけ)
UPDATE "products" SET
  "other_sheet"      = coalesce("extra"->>'sheet' = 'other', false),
  "option_mode"      = coalesce("extra"->>'sheetMode' = 'Optionモード', false),
  "template_rel_key" = "extra"->>'plTemplateRelKey'
WHERE "extra" ? 'specRows';

-- Amazon の ASIN 一覧(以前は各商品の extra.amazonAsin。シートの同じ SKU は同じ内容)
INSERT INTO "amazon_asins" ("account", "sku", "product_id_value", "product_id_type", "fulfillment_channel", "duplicated")
SELECT CASE a.kind WHEN 'sd' THEN 'SD' ELSE 'IV' END, e.key,
       nullif(e.value->>'id', ''), nullif(e.value->>'type', ''), nullif(e.value->>'ch', ''),
       coalesce((e.value->>'dup')::boolean, false)
FROM "products" p
CROSS JOIN LATERAL (VALUES ('iv'), ('sd')) AS a(kind)
CROSS JOIN LATERAL jsonb_each(coalesce(p."extra"->'amazonAsin'->a.kind, '{}'::jsonb)) AS e
WHERE p."extra" ? 'amazonAsin'
ON CONFLICT ("account", "sku") DO NOTHING;

ALTER TABLE "products" DROP COLUMN "extra";
