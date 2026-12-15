// Excelインポートのジョブ実行と進捗管理
// 差分更新: 商品コードでupsert（ファイルに無い既存商品はそのまま）
// 全入れ替え: upsert後、対象種別のうちファイルに無い既存商品を論理削除
// 中止: 書き込みは全体を1つのトランザクションで行い、中止(画面の［中止］)や異常終了のときは取込前の状態に戻す。
//       商品ごとにセーブポイントを置き、1商品の失敗はその商品だけ戻してエラーに記録し、次の商品へ進む(従来どおり)
//
// 実行場所は環境で切り替える（documents/03_設計/01_全体/06_連携エンジン・インフラ設計.md）
// - ローカル/Docker: 同じプロセスの中でバックグラウンド実行（進捗はメモリ優先＋DB）
// - GCP: 環境変数 IMPORT_JOB_NAME があれば、アップロードされたブックをストレージ(GCS)に置き、
//        Cloud Run ジョブ(scripts/run-import-job.ts)を起動する。進捗はジョブがDBへ書き、APIはDBを読む
//        (Cloud Run サービスは応答後にCPUが割り当てられないため、サービス内では処理しない)
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { extractWorkbook, type LedgerRowJson, type ProductJson } from "./excelExtract.js";
import { readFileBuffer, removeFile, saveFile } from "./storage.js";

export type ImportMode = "diff" | "replace";

// 取込後のマスタ確認(管理者が「マスタに追加するか」を選ぶための材料)
// - values: 取り込んだ商品にあって汎用マスタ(master_items)に無い値。取込では追加せず、画面で選んで追加する
// - newMakers: この取込で新しく作ったメーカー(商品の紐付けに必要なため取込時に作る。表記の確認・補完用)
// - reviewedAt/By: 「確認済み」にした日時・実行者
export type MasterReviewValue = { type: string; value: string; count: number; samples: string[] };
export type MasterReview = {
  values: MasterReviewValue[];
  newMakers: Array<{ id: number; makerCode: string; nameJp: string }>;
  reviewedAt?: string;
  reviewedBy?: string;
};

export type ImportJob = {
  id: string;
  fileName: string;
  bookType?: "PL" | "CF";
  mode: ImportMode;
  status: "QUEUED" | "PARSING" | "RUNNING" | "DONE" | "ERROR" | "CANCELED";
  total: number;
  processed: number;
  created: number;
  updated: number;
  changed: number; // 内容が変わった既存商品の数(updated は取り込んだ既存商品すべて)
  softDeleted: number;
  errors: string[];
  startedAt: string;
  finishedAt?: string;
  triggeredBy: string;
  masterReview?: MasterReview;
  cancelRequestedAt?: string;
  cancelRequestedBy?: string;
};

const jobs = new Map<string, ImportJob>();

// 実行履歴はDBへ永続化する（進捗のリアルタイム値はメモリ優先）
async function persistJob(job: ImportJob): Promise<void> {
  const data = {
    fileName: job.fileName,
    bookType: job.bookType ?? null,
    mode: job.mode,
    status: job.status,
    total: job.total,
    processed: job.processed,
    created: job.created,
    updated: job.updated,
    changed: job.changed,
    softDeleted: job.softDeleted,
    errors: job.errors,
    triggeredBy: job.triggeredBy,
    startedAt: new Date(job.startedAt),
    finishedAt: job.finishedAt ? new Date(job.finishedAt) : null,
    masterReview: job.masterReview ? (job.masterReview as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
  };
  await prisma.importJob
    .upsert({ where: { id: job.id }, create: { id: job.id, ...data }, update: data })
    .catch((e) => console.error("import job persist failed:", e));
}

function rowToJob(row: {
  id: string;
  fileName: string;
  bookType: string | null;
  mode: string;
  status: string;
  total: number;
  processed: number;
  created: number;
  updated: number;
  changed?: number;
  softDeleted: number;
  errors: unknown;
  triggeredBy: string;
  startedAt: Date;
  finishedAt: Date | null;
  masterReview: unknown;
  cancelRequestedAt?: Date | null;
  cancelRequestedBy?: string | null;
}): ImportJob {
  return {
    id: row.id,
    fileName: row.fileName,
    bookType: (row.bookType as "PL" | "CF" | null) ?? undefined,
    mode: row.mode as ImportMode,
    status: row.status as ImportJob["status"],
    total: row.total,
    processed: row.processed,
    created: row.created,
    updated: row.updated,
    changed: row.changed ?? 0,
    softDeleted: row.softDeleted,
    errors: (row.errors as string[]) ?? [],
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString(),
    triggeredBy: row.triggeredBy,
    masterReview: (row.masterReview as MasterReview | null) ?? undefined,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString(),
    cancelRequestedBy: row.cancelRequestedBy ?? undefined,
  };
}

// 実行中のまま一定時間を過ぎたジョブは、異常終了(メモリ超過・タイムアウト等でエラー記録前に落ちた)とみなす。
// Cloud Run ジョブのタスクタイムアウト(30分)より長くする
const STALE_MS = 40 * 60 * 1000;
const ACTIVE = new Set(["QUEUED", "PARSING", "RUNNING"]);

async function markStale(job: ImportJob): Promise<ImportJob> {
  if (!ACTIVE.has(job.status) || jobs.has(job.id)) return job;
  if (Date.now() - new Date(job.startedAt).getTime() < STALE_MS) return job;
  job.status = "ERROR";
  job.errors.push("取込が完了しないまま時間切れになりました(処理が異常終了した可能性があります)。もう一度実行してください");
  job.finishedAt = new Date().toISOString();
  await persistJob(job);
  return job;
}

export async function getJob(id: string): Promise<ImportJob | undefined> {
  const live = jobs.get(id);
  if (live) return live;
  const row = await prisma.importJob.findUnique({ where: { id } });
  return row ? markStale(rowToJob(row)) : undefined;
}

export async function listJobs(): Promise<ImportJob[]> {
  const rows = await prisma.importJob.findMany({ orderBy: { startedAt: "desc" }, take: 30 });
  // 実行中ジョブはメモリの最新進捗で上書き
  return Promise.all(rows.map((row) => jobs.get(row.id) ?? markStale(rowToJob(row))));
}

// PLブックの商品コードは「XX-9999…」形式、CFブックは「XXX999」形式
function isPlBookCode(code: string): boolean {
  return /^[A-Z]+-\d/.test(code);
}

// 汎用マスタの種別と、取込データ(ProductJson)の項目の対応(scripts/extract-masters.ts と同じ)
function masterValuesOf(p: ProductJson): Array<[string, unknown]> {
  const l = (p.lightingAttrs ?? {}) as Record<string, unknown>;
  const f = (p.fanAttrs ?? {}) as Record<string, unknown>;
  return [
    ["supplier", p.supplier],
    ["warranty", p.warranty],
    // PL のメーカー独自のカラー名(本体カラー)はマスタ登録不要。PL は型番用カラー・カテゴリ(カラー)を確認する
    ["body_color", isPlBookCode(p.productCode) ? null : p.bodyColor],
    ["color_code", p.colorCode],
    ["color_category", p.colorCategory],
    ["installation_type", l.installationType],
    ["bulb_base", l.bulbBase],
    ["bulb_color", l.bulbColor],
    ["material", l.material],
    ["light_color", f.lightColor],
    ["motor_type", f.motorType],
  ];
}

// 取り込んだ商品の値のうち、汎用マスタに無いもの(無効にした値は「登録済み」とみなす)
async function findMissingMasterValues(products: ProductJson[]): Promise<MasterReviewValue[]> {
  const found = new Map<string, MasterReviewValue>();
  for (const p of products) {
    for (const [type, raw] of masterValuesOf(p)) {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) continue;
      const key = `${type}\t${value}`;
      const v = found.get(key) ?? { type, value, count: 0, samples: [] };
      v.count++;
      if (v.samples.length < 3) v.samples.push(p.productCode);
      found.set(key, v);
    }
  }
  const registered = new Set(
    (await prisma.masterItem.findMany({ select: { type: true, value: true } })).map((m) => `${m.type}\t${m.value}`)
  );
  return [...found.entries()]
    .filter(([key]) => !registered.has(key))
    .map(([, v]) => v)
    .sort((a, b) => a.type.localeCompare(b.type) || b.count - a.count);
}

// 画面表示用: 取込後にマスタへ追加された値を除く(追加すると一覧から消える)
export async function withPendingReview(jobs: ImportJob[]): Promise<ImportJob[]> {
  if (!jobs.some((j) => j.masterReview?.values.length)) return jobs;
  const registered = new Set(
    (await prisma.masterItem.findMany({ select: { type: true, value: true } })).map((m) => `${m.type}\t${m.value}`)
  );
  return jobs.map((j) =>
    j.masterReview
      ? {
          ...j,
          masterReview: {
            ...j.masterReview,
            values: j.masterReview.values.filter((v) => !registered.has(`${v.type}\t${v.value}`)),
          },
        }
      : j
  );
}

// 台帳の日付列(YYYY-MM-DD。PLのみ)を Date 列の値にする。キーが無い(CFの取込)ときは触らない
const LEDGER_DATE_KEYS = ["workDate", "newRegDate", "publishedDate", "eolDate"] as const;
function ledgerDateFields(p: Record<string, unknown>): Record<string, Date | null> {
  const out: Record<string, Date | null> = {};
  for (const k of LEDGER_DATE_KEYS) {
    if (!(k in p)) continue;
    const v = p[k];
    out[k] = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  }
  return out;
}

function clean(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

// 中止の依頼があったときに投げる(トランザクションを巻き戻すため)
class ImportCanceled extends Error {}

// 中止の依頼を確かめる間隔(商品数)。Cloud Run ジョブは別プロセスなので DB の列を見る
const CANCEL_CHECK_EVERY = 50;

async function cancelRequested(job: ImportJob): Promise<boolean> {
  if (job.cancelRequestedAt) return true;
  const row = await prisma.importJob.findUnique({
    where: { id: job.id },
    select: { cancelRequestedAt: true, cancelRequestedBy: true },
  });
  if (!row?.cancelRequestedAt) return false;
  job.cancelRequestedAt = row.cancelRequestedAt.toISOString();
  job.cancelRequestedBy = row.cancelRequestedBy ?? undefined;
  return true;
}

async function throwIfCanceled(job: ImportJob): Promise<void> {
  if (await cancelRequested(job)) throw new ImportCanceled();
}

// トランザクションの上限時間。Cloud Run ジョブのタスクタイムアウト(30分)に合わせる
const TX_TIMEOUT_MS = 30 * 60 * 1000;

async function runImport(job: ImportJob, buffer: Buffer): Promise<void> {
  const { bookType, products, makers, amazonAsins = [] } = extractWorkbook(buffer);
  job.bookType = bookType;
  job.total = products.length;
  await throwIfCanceled(job); // 解析中に中止された
  job.status = "RUNNING";
  await persistJob(job);

  const newMakers = await prisma.$transaction(
    async (tx) => {
      const created = await writeProducts(tx, job, bookType, products, makers);
      await writeAmazonAsins(tx, amazonAsins);
      return created;
    },
    { timeout: TX_TIMEOUT_MS, maxWait: 60 * 1000 }
  );

  job.masterReview = { values: await findMissingMasterValues(products), newMakers };

  job.status = "DONE";
  job.finishedAt = new Date().toISOString();
  await persistJob(job);
  jobs.delete(job.id); // 以後はDBの履歴を参照
}

type Tx = Prisma.TransactionClient;
type Extracted = ReturnType<typeof extractWorkbook>;

// Amazon の ASIN 一覧: ブックにあったシートの分だけ、シートの内容に入れ替える
async function writeAmazonAsins(tx: Tx, sheets: NonNullable<Extracted["amazonAsins"]>): Promise<void> {
  for (const sheet of sheets) {
    await tx.amazonAsin.deleteMany({ where: { account: sheet.account } });
    for (let i = 0; i < sheet.rows.length; i += 5000) {
      await tx.amazonAsin.createMany({ data: sheet.rows.slice(i, i + 5000).map((r) => ({ account: sheet.account, ...r })) });
    }
  }
}

// 取込の書き込み本体(トランザクションの中で実行する)。新しく作ったメーカーを返す
async function writeProducts(
  tx: Tx,
  job: ImportJob,
  bookType: Extracted["bookType"],
  products: Extracted["products"],
  makers: Extracted["makers"]
): Promise<MasterReview["newMakers"]> {
  // メーカー（既存は上書きしない: 運用で編集した名称を守る）。新しく作ったものはマスタ確認に載せる
  const makerMap = new Map<string, number>();
  const knownMakerCodes = new Set(
    (await tx.maker.findMany({ select: { makerCode: true } })).map((m) => m.makerCode)
  );
  const newMakers: MasterReview["newMakers"] = [];
  for (const m of makers) {
    const maker = await tx.maker.upsert({
      where: { makerCode: m.makerCode },
      create: { makerCode: m.makerCode, nameJp: m.nameJp, nameEn: m.nameEn, imgFolder: m.imgFolder },
      update: {},
    });
    makerMap.set(m.makerCode, maker.id);
    if (!knownMakerCodes.has(m.makerCode)) {
      newMakers.push({ id: maker.id, makerCode: maker.makerCode, nameJp: maker.nameJp });
    }
  }

  const channels = await tx.channel.findMany();
  const channelByCode = new Map(channels.map((c) => [c.code, c.id]));
  // 既存商品の前回の取込内容(ハッシュ)。内容が変わった商品だけを「取込で変更」として記録する
  const existing = new Map(
    (
      await tx.product.findMany({ select: { productCode: true, importHash: true, deletedAt: true } })
    ).map((p) => [p.productCode, p])
  );
  const changes: { productId: number; kind: "NEW" | "CHANGED" }[] = [];

  for (const p of products) {
    if (job.processed % CANCEL_CHECK_EVERY === 0) await throwIfCanceled(job);
    await tx.$executeRawUnsafe("SAVEPOINT import_product");
    try {
      const {
        makerCode,
        lightingAttrs,
        fanAttrs,
        images = [],
        variations = [],
        setComponents = [],
        channelPrices = [],
        ledgerRows = [],
        ...productFields
      } = p as ProductJson & { ledgerRows?: LedgerRowJson[] };

      const data = clean({
        ...productFields,
        makerId: makerCode ? (makerMap.get(makerCode as string) ?? null) : null,
        releaseDate: p.releaseDate ? new Date(p.releaseDate as string) : null,
        ...ledgerDateFields(p),
        deletedAt: null, // 再登場した商品は論理削除を解除
      }) as unknown as Prisma.ProductUncheckedCreateInput;

      const before = existing.get(p.productCode);
      const isNew = !before;
      // 取込内容(ブックから読んだ商品1件分すべて: 台帳の行・SKU・画像・価格を含む)のハッシュ
      const importHash = createHash("sha256").update(JSON.stringify(p)).digest("hex");
      const product = await tx.product.upsert({
        where: { productCode: p.productCode },
        create: { ...data, importHash },
        update: { ...data, importHash },
      });
      // 前回のハッシュが無い商品(この機能より前に取り込んだもの)は比べられないので、変更として扱わない(次回から判定)。
      // 論理削除から戻った商品は変更として扱う
      const kind = isNew
        ? "NEW"
        : before.deletedAt || (before.importHash != null && before.importHash !== importHash)
          ? "CHANGED"
          : null;

      if (lightingAttrs) {
        const attrs = clean(lightingAttrs) as Prisma.ProductLightingAttrsUncheckedCreateInput;
        await tx.productLightingAttrs.upsert({
          where: { productId: product.id },
          create: { ...attrs, productId: product.id },
          update: attrs,
        });
      }
      if (fanAttrs) {
        const attrs = clean(fanAttrs) as Prisma.ProductFanAttrsUncheckedCreateInput;
        await tx.productFanAttrs.upsert({
          where: { productId: product.id },
          create: { ...attrs, productId: product.id },
          update: attrs,
        });
      }

      await tx.productImage.deleteMany({ where: { productId: product.id } });
      if (images.length > 0) {
        await tx.productImage.createMany({
          data: images.map((img) => ({
            ...(clean(img) as Prisma.ProductImageCreateManyInput),
            productId: product.id,
          })),
        });
      }

      // シートから消えた行(SKU)は削除する(残すとバリエーションCSVに旧行が出る・枝番の一意制約に当たる)
      await tx.productVariation.deleteMany({
        where: {
          productId: product.id,
          skuCode: { notIn: variations.map((v) => v.skuCode as string) },
        },
      });
      for (const v of variations) {
        const { images: vImages, ...vFields } = v as Record<string, unknown> & { images?: Prisma.ProductVariationImageCreateManyVariationInput[] };
        const vData = clean(vFields) as Prisma.ProductVariationUncheckedCreateInput;
        const saved = await tx.productVariation.upsert({
          where: { skuCode: v.skuCode as string },
          create: { ...vData, productId: product.id },
          update: { ...vData, productId: product.id },
        });
        // 行ごとの画像(PL)は取込のたびに作り直す
        await tx.productVariationImage.deleteMany({ where: { variationId: saved.id } });
        if (vImages?.length) {
          await tx.productVariationImage.createMany({ data: vImages.map((img) => ({ ...img, variationId: saved.id })) });
        }
      }

      // 台帳の行の生セル(楽天 GAS の移植等が使う)は取込のたびに作り直す
      await tx.ledgerRow.deleteMany({ where: { productId: product.id } });
      if (ledgerRows.length > 0) {
        await tx.ledgerRow.createMany({
          data: ledgerRows.map((r) => ({ ...r, cells: JSON.stringify(r.cells), productId: product.id })),
        });
      }

      await tx.setComponent.deleteMany({ where: { setProductId: product.id } });
      if (setComponents.length > 0) {
        await tx.setComponent.createMany({
          data: setComponents.map((c, i) => ({
            ...(clean(c) as Prisma.SetComponentCreateManyInput),
            setProductId: product.id,
            sortNo: i + 1,
          })),
        });
      }

      for (const cp of channelPrices) {
        const channelId = channelByCode.get(cp.channelCode);
        if (!channelId) continue;
        await tx.productChannelPrice.upsert({
          where: { productId_channelId: { productId: product.id, channelId } },
          create: { productId: product.id, channelId, price: cp.price },
          update: { price: cp.price },
        });
      }

      await tx.$executeRawUnsafe("RELEASE SAVEPOINT import_product");
      if (isNew) job.created++;
      else job.updated++;
      if (kind) changes.push({ productId: product.id, kind });
      if (kind === "CHANGED") job.changed++;
    } catch (e) {
      // この商品の書き込みだけ戻す(戻さないとトランザクション全体が使えなくなる)
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT import_product");
      const message = e instanceof Error ? (e.message.split("\n").pop() ?? e.message) : String(e);
      job.errors.push(`${p.productCode}: ${message}`);
    }
    job.processed++;
    if (job.processed % 200 === 0) await persistJob(job); // 途中経過も定期的に保存
  }

  // 全入れ替え: 取り込んだブックの商品のうち、ファイルに無い既存商品を論理削除。
  // PLブックにもシーリングファン区分の商品があるため、カテゴリではなく商品コード形式(ブック)で範囲を決める
  if (job.mode === "replace") {
    const importedCodes = new Set(products.map((p) => p.productCode));
    const live = await tx.product.findMany({
      where: { deletedAt: null },
      select: { id: true, productCode: true },
    });
    const staleIds = live
      .filter((p) => isPlBookCode(p.productCode) === (bookType === "PL"))
      .filter((p) => !importedCodes.has(p.productCode))
      .map((p) => p.id);
    const result = await tx.product.updateMany({
      where: { id: { in: staleIds } },
      data: { deletedAt: new Date() },
    });
    job.softDeleted = result.count;
  }

  // 新規・内容の変更があった商品を記録(中止・エラー時はトランザクションごと戻る)
  for (let i = 0; i < changes.length; i += 5000) {
    await tx.importJobChange.createMany({
      data: changes.slice(i, i + 5000).map((c) => ({ jobId: job.id, ...c })),
      skipDuplicates: true,
    });
  }

  await throwIfCanceled(job); // 最後の確認(ここを過ぎるとコミットする)
  return newMakers;
}

// ストレージ上のアップロード済みブックの置き場所(Cloud Run ジョブが読む)
function uploadKey(jobId: string): string {
  return `imports/${jobId}`;
}

async function failJob(job: ImportJob, e: unknown): Promise<void> {
  if (e instanceof ImportCanceled) {
    // 書き込みはトランザクションごと戻っている。件数も取込前の状態に合わせて0に戻す
    job.status = "CANCELED";
    job.created = 0;
    job.updated = 0;
    job.changed = 0;
    job.softDeleted = 0;
    job.errors = [];
  } else {
    job.status = "ERROR";
    job.errors.push(e instanceof Error ? e.message : String(e));
  }
  job.finishedAt = new Date().toISOString();
  await persistJob(job);
  jobs.delete(job.id);
}

// Cloud Run ジョブを起動する(ジョブIDを環境変数で渡す)。認証はメタデータサーバのトークン(サービスのSA)
async function triggerCloudRunJob(jobName: string, jobId: string): Promise<void> {
  const tokenRes = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" } }
  );
  if (!tokenRes.ok) throw new Error(`取込ジョブの起動に失敗しました(認証トークン取得: ${tokenRes.status})`);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const res = await fetch(`https://run.googleapis.com/v2/${jobName}:run`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      overrides: { containerOverrides: [{ env: [{ name: "IMPORT_JOB_ID", value: jobId }] }] },
    }),
  });
  if (!res.ok) throw new Error(`取込ジョブの起動に失敗しました(${res.status}): ${(await res.text()).slice(0, 300)}`);
}

export async function startImportJob(
  fileName: string,
  buffer: Buffer,
  mode: ImportMode,
  triggeredBy: string
): Promise<ImportJob> {
  // 同時実行はしない(同じブックを並行して取り込むと商品・SKUの更新が衝突する)
  const running = (await listJobs()).find((j) => ACTIVE.has(j.status));
  if (running) {
    throw Object.assign(new Error(`取込が実行中です(${running.fileName})。完了してから実行してください`), { status: 409 });
  }
  const job: ImportJob = {
    id: randomUUID(),
    fileName,
    mode,
    status: "QUEUED",
    total: 0,
    processed: 0,
    created: 0,
    updated: 0,
    changed: 0,
    softDeleted: 0,
    errors: [],
    startedAt: new Date().toISOString(),
    triggeredBy,
  };
  await persistJob(job);

  const jobName = process.env.IMPORT_JOB_NAME;
  if (jobName) {
    // GCP: ブックをストレージに置いて Cloud Run ジョブを起動
    try {
      await saveFile(uploadKey(job.id), buffer, "application/octet-stream");
      await triggerCloudRunJob(jobName, job.id);
    } catch (e) {
      await removeFile(uploadKey(job.id));
      await failJob(job, e);
    }
    return job;
  }

  // ローカル: 同じプロセスの中でバックグラウンド実行
  job.status = "PARSING";
  jobs.set(job.id, job);
  runImport(job, buffer).catch((e) => failJob(job, e));
  return job;
}

// 取込の中止を依頼する。実行中の取込は次の確認(50商品ごと)で止まり、書き込みをすべて戻して CANCELED になる。
// Cloud Run ジョブの起動待ち(QUEUED)なら、その場で CANCELED にする(起動したジョブは何もせずに終わる)
export async function requestCancel(jobId: string, requestedBy: string): Promise<ImportJob> {
  const job = await getJob(jobId);
  if (!job) throw Object.assign(new Error("ジョブが見つかりません"), { status: 404 });
  if (!ACTIVE.has(job.status)) {
    throw Object.assign(new Error("この取込は既に終わっているため中止できません"), { status: 409 });
  }
  const now = new Date();
  await prisma.importJob.update({
    where: { id: jobId },
    data: { cancelRequestedAt: now, cancelRequestedBy: requestedBy },
  });
  job.cancelRequestedAt = now.toISOString();
  job.cancelRequestedBy = requestedBy;

  if (job.status === "QUEUED" && !jobs.has(jobId)) {
    const res = await prisma.importJob.updateMany({
      where: { id: jobId, status: "QUEUED" },
      data: { status: "CANCELED", finishedAt: now },
    });
    if (res.count > 0) {
      job.status = "CANCELED";
      job.finishedAt = now.toISOString();
    }
  }
  return job;
}

// Cloud Run ジョブ(scripts/run-import-job.ts)の本体: DBのジョブ行とストレージのブックから取込を実行する
export async function runImportJobById(jobId: string): Promise<ImportJob> {
  const row = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!row) throw new Error(`取込ジョブが見つかりません: ${jobId}`);
  const job = rowToJob(row);
  if (job.status === "CANCELED") {
    // 起動を待つ間に中止された
    await removeFile(uploadKey(job.id));
    return job;
  }
  if (job.status !== "QUEUED") throw new Error(`取込ジョブが待機中ではありません: ${jobId} (${job.status})`);
  jobs.set(job.id, job);
  try {
    job.status = "PARSING";
    await persistJob(job);
    const buffer = await readFileBuffer(uploadKey(job.id));
    if (!buffer) throw new Error("アップロードされたファイルが見つかりません");
    await runImport(job, buffer);
  } catch (e) {
    await failJob(job, e);
  } finally {
    await removeFile(uploadKey(job.id));
  }
  return job;
}

// 取込のマスタ確認: 選んだ値を汎用マスタに追加する(各種別の末尾に並べる。既にあるものは無視)
export async function addMasterValues(
  jobId: string,
  items: Array<{ type: string; value: string }>
): Promise<number> {
  const job = await getJob(jobId);
  if (!job?.masterReview) throw Object.assign(new Error("マスタ確認の対象がありません"), { status: 404 });
  const candidates = new Set(job.masterReview.values.map((v) => `${v.type}\t${v.value}`));
  const picked = items.filter((i) => candidates.has(`${i.type}\t${i.value}`));
  if (picked.length !== items.length) {
    throw Object.assign(new Error("この取込で見つかった値以外は追加できません"), { status: 400 });
  }
  let added = 0;
  for (const type of new Set(picked.map((i) => i.type))) {
    const max = await prisma.masterItem.aggregate({ where: { type }, _max: { sortNo: true } });
    let sortNo = Math.max(max._max.sortNo ?? 0, 0);
    const result = await prisma.masterItem.createMany({
      data: picked.filter((i) => i.type === type).map((i) => ({ type, value: i.value, sortNo: ++sortNo })),
      skipDuplicates: true,
    });
    added += result.count;
  }
  return added;
}

// 取込のマスタ確認を「確認済み」にする(残った値はマスタに追加しないと判断したもの)
export async function markMasterReviewed(jobId: string, reviewedBy: string): Promise<void> {
  const job = await getJob(jobId);
  if (!job?.masterReview) throw Object.assign(new Error("マスタ確認の対象がありません"), { status: 404 });
  job.masterReview = { ...job.masterReview, reviewedAt: new Date().toISOString(), reviewedBy };
  await prisma.importJob.update({
    where: { id: jobId },
    data: { masterReview: job.masterReview as unknown as Prisma.InputJsonValue },
  });
}
