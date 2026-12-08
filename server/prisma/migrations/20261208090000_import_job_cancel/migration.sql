-- AlterTable
ALTER TABLE "import_jobs" ADD COLUMN     "cancel_requested_at" TIMESTAMP(3),
ADD COLUMN     "cancel_requested_by" TEXT;
