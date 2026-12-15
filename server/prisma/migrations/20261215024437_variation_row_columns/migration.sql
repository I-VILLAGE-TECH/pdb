-- AlterTable
ALTER TABLE "product_variations" ADD COLUMN     "arrival_text" TEXT,
ADD COLUMN     "bulb_base" TEXT,
ADD COLUMN     "color_category" TEXT,
ADD COLUMN     "comment" TEXT,
ADD COLUMN     "depth_mm" DOUBLE PRECISION,
ADD COLUMN     "function_detail1" TEXT,
ADD COLUMN     "function_detail2" TEXT,
ADD COLUMN     "function_detail3" TEXT,
ADD COLUMN     "function_detail4" TEXT,
ADD COLUMN     "function_detail5" TEXT,
ADD COLUMN     "height_mm" DOUBLE PRECISION,
ADD COLUMN     "is_open_price" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "item_type" TEXT,
ADD COLUMN     "list_price_intax" INTEGER,
ADD COLUMN     "main_group" TEXT,
ADD COLUMN     "total_height_max_mm" DOUBLE PRECISION,
ADD COLUMN     "total_height_min_mm" DOUBLE PRECISION,
ADD COLUMN     "width_mm" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "product_variation_images" (
    "id" SERIAL NOT NULL,
    "variation_id" INTEGER NOT NULL,
    "image_type" "image_type" NOT NULL,
    "sort_no" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,

    CONSTRAINT "product_variation_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_variation_images_variation_id_image_type_sort_no_key" ON "product_variation_images"("variation_id", "image_type", "sort_no");

-- AddForeignKey
ALTER TABLE "product_variation_images" ADD CONSTRAINT "product_variation_images_variation_id_fkey" FOREIGN KEY ("variation_id") REFERENCES "product_variations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
