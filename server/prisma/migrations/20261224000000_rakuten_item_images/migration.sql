-- 楽天の画像の新しい名前(商品ごとの名前)と、アプリ全体の設定
CREATE TABLE "rakuten_item_images" (
    "id" SERIAL NOT NULL,
    "book" TEXT NOT NULL,
    "item_code" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "folder" TEXT NOT NULL,
    "renamed_name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rakuten_item_images_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "rakuten_item_images_path_key" ON "rakuten_item_images"("path");
CREATE UNIQUE INDEX "rakuten_item_images_book_item_code_file_name_key" ON "rakuten_item_images"("book", "item_code", "file_name");
CREATE INDEX "rakuten_item_images_book_folder_idx" ON "rakuten_item_images"("book", "folder");

CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);
