-- AlterTable
ALTER TABLE "product_variations" ADD COLUMN     "brightness_lm" DOUBLE PRECISION,
ADD COLUMN     "color_temp_high" DOUBLE PRECISION,
ADD COLUMN     "color_temp_low" DOUBLE PRECISION,
ADD COLUMN     "cord_length_mm" DOUBLE PRECISION,
ADD COLUMN     "inclined_ceiling" DOUBLE PRECISION,
ADD COLUMN     "initial_bulb_type" TEXT,
ADD COLUMN     "list_price_extax" DOUBLE PRECISION,
ADD COLUMN     "op_category" TEXT,
ADD COLUMN     "ra_value" DOUBLE PRECISION,
ADD COLUMN     "row_kind" TEXT,
ADD COLUMN     "step_switching" TEXT,
ADD COLUMN     "weight_kg" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "option_mode" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "other_sheet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "register_flag" TEXT,
ADD COLUMN     "template_rel_key" TEXT;
