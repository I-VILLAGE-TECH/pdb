import { defineConfig } from "vitest/config";

// 単体テスト(DB を使わない)。出力全体の確認は tools/csv-compare/golden.sh(npm run test:golden)
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});
