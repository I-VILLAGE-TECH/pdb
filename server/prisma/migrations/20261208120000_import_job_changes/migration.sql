-- AlterTable
ALTER TABLE "import_jobs" ADD COLUMN     "changed" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "import_hash" TEXT;

-- CreateTable
CREATE TABLE "import_job_changes" (
    "job_id" TEXT NOT NULL,
    "product_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,

    CONSTRAINT "import_job_changes_pkey" PRIMARY KEY ("job_id","product_id")
);

-- CreateIndex
CREATE INDEX "import_job_changes_product_id_idx" ON "import_job_changes"("product_id");

-- AddForeignKey
ALTER TABLE "import_job_changes" ADD CONSTRAINT "import_job_changes_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "import_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_job_changes" ADD CONSTRAINT "import_job_changes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

