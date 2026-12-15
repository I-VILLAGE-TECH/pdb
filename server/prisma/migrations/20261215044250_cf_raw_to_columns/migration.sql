-- AlterTable
ALTER TABLE "product_fan_attrs" ADD COLUMN     "remote_type" TEXT,
ADD COLUMN     "wind_volume_label" TEXT,
ALTER COLUMN "tatami_from" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "tatami_to" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "amazon_delete_flag" TEXT,
ADD COLUMN     "arrival_text" TEXT,
ADD COLUMN     "ident_no" INTEGER,
ADD COLUMN     "maker_display_name" TEXT,
ADD COLUMN     "name_id" TEXT,
ADD COLUMN     "priority" TEXT,
ADD COLUMN     "yahoo_list_price_url" TEXT,
ALTER COLUMN "width_mm" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "height_mm" SET DATA TYPE DOUBLE PRECISION,
ALTER COLUMN "weight_kg" SET DATA TYPE DECIMAL(9,3);
