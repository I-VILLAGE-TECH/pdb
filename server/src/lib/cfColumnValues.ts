// CF の出力(楽天・futureshop・Yahoo・Amazon)が読む台帳の値を、通常のカラムから作る。
// 出力側は台帳のセルの型(数値か文字列か。VBA の VarType 判定)に合わせて書かれているため、
// キーと型は以前の取込で products.extra に持っていた写し(productNameRaw・widthRaw など)と同じにしている。
// 画面で登録・編集した商品も、取り込んだ商品と同じようにここから出力される
import type { Prisma } from "@prisma/client";

type Variation = {
  variationNo: number;
  axisName: string | null;
  optionValue: string | null;
  modelNumber: string | null;
  additionalLeadTime: string | null;
  imageName: string | null;
};
type Image = { imageType: string; sortNo: number; fileName: string };

export type CfColumnSource = {
  extra: Prisma.JsonValue;
  summary: string | null;
  modelNumber: string | null;
  combinationModel: string | null;
  janCode: string | null;
  priority: string | null;
  identNo: number | null;
  arrivalText: string | null;
  nameId: string | null;
  makerDisplayName: string | null;
  amazonDeleteFlag: string | null;
  yahooListPriceUrl: string | null;
  isOpenPrice: boolean;
  listPriceInTax: number | null;
  moneyBackDays: number | null;
  widthMm: number | null;
  heightMm: number | null;
  weightKg: Prisma.Decimal | null;
  exampleUrl: string | null;
  detail: string | null;
  descriptions: Prisma.JsonValue;
  videoHtmls: Prisma.JsonValue;
  fanAttrs: {
    windSpeed: Prisma.Decimal | null;
    windVolume: Prisma.Decimal | null;
    windVolumeLabel: string | null;
    extensionPipe: string | null;
    rhythmMode: boolean;
    remoteType: string | null;
    wattEquivalent: string | null;
    brightnessLm: number | null;
    tatamiTo: number | null;
    angledCeiling: string | null;
    installNotes: Prisma.JsonValue;
  } | null;
  variations: Variation[];
  images: Image[];
};

const NUMERIC = /^-?\d+(\.\d+)?$/;
// 文字列のカラムに入っている台帳のセル値を、数値のセルだったものは数値に戻す
export function cellOf(text: string | null | undefined): number | string | null {
  if (text == null || text === "") return null;
  return NUMERIC.test(text) ? Number(text) : text;
}
function numOf(v: Prisma.Decimal | number | null | undefined): number | null {
  return v == null ? null : Number(v);
}

// バリエーションの無い商品は、取込で商品の型番を持つバリエーションを1つ作る(型番_バリエーション1〜3は空)
function isDefaultVariation(p: CfColumnSource): boolean {
  if (p.variations.length !== 1) return false;
  const v = p.variations[0];
  return (
    v.axisName == null &&
    v.optionValue == null &&
    v.additionalLeadTime == null &&
    v.modelNumber === (p.modelNumber ?? p.combinationModel)
  );
}

const cache = new WeakMap<object, Record<string, unknown>>();

/** 出力が読む CF の台帳の値(キーは以前の extra の写しと同じ)。それ以外の extra のキーはそのまま */
export function cfColumnValues(p: CfColumnSource): Record<string, unknown> {
  const hit = cache.get(p);
  if (hit) return hit;
  const f = p.fanAttrs;
  const variation = (no: number) => p.variations.find((v) => v.variationNo === no);
  const image = (type: string, sortNo: number) =>
    p.images.find((i) => i.imageType === type && i.sortNo === sortNo)?.fileName ?? null;
  const video = (p.videoHtmls ?? {}) as Record<string, string | null>;
  const notes = (f?.installNotes ?? {}) as Record<string, string | null>;
  const descriptions = (Array.isArray(p.descriptions) ? p.descriptions : []) as Array<{ label: string; body: string }>;
  const defaultVariation = isDefaultVariation(p);
  const windVolume = f?.windVolumeLabel ?? numOf(f?.windVolume);
  const watt = f?.wattEquivalent != null && NUMERIC.test(f.wattEquivalent) ? Number(f.wattEquivalent) : null;

  const values: Record<string, unknown> = {
    ...((p.extra ?? {}) as Record<string, unknown>),
    priority: p.priority,
    amazonDeleteFlag: p.amazonDeleteFlag,
    yahooListPriceUrl: p.yahooListPriceUrl,
    cfVariationModels: [1, 2, 3].map((no) => (defaultVariation ? null : (variation(no)?.modelNumber ?? null))),
    identNo: p.identNo,
    arrivalText: p.arrivalText,
    listPriceRaw: p.isOpenPrice ? "O" : p.listPriceInTax != null ? String(p.listPriceInTax) : null,
    moneyBack90: p.moneyBackDays === 0 ? "なし" : p.moneyBackDays === 90 ? "○" : null,
    makerCellName: p.makerDisplayName,
    windVolumeRaw: windVolume == null ? null : String(windVolume),
    nameId: p.nameId,
    janRaw: p.janCode,
    productNameRaw: p.summary,
    widthRaw: p.widthMm,
    heightRaw: p.heightMm,
    weightRaw: numOf(p.weightKg),
    // 画像データM1〜E1(台帳の列順。5〜7番目は動画HTML)
    cfImageCells: [
      image("MAIN", 1),
      image("MAIN", 2),
      image("FEATURE", 1),
      image("FEATURE", 2),
      video.fs ?? null,
      video.yahoo ?? null,
      video.rakuten ?? null,
      ...Array.from({ length: 10 }, (_, i) => image("IMAGE", i + 1)),
      image("SIZE", 1),
      image("SIZE", 2),
      image("FUNCTION", 1),
      image("FUNCTION", 2),
      image("FUNCTION", 3),
      image("REMOTE", 1),
      image("ACCESSORY", 1),
    ],
    ductRailRaw: notes.ductRail ?? null,
    exampleUrlRaw: p.exampleUrl,
    subIntro1Raw: p.detail,
    subIndividualCell: descriptions.find((d) => d.label === "サブ紹介文_個別")?.body ?? null,
    windSpeedCell: numOf(f?.windSpeed),
    windVolumeCell: windVolume,
    pipeLengthCell: cellOf(f?.extensionPipe),
    rhythmRaw: f?.rhythmMode ? "あり" : null,
    remoteRaw: f?.remoteType ?? null,
    wattRaw: watt,
    lumenRaw: f?.brightnessLm ?? null,
    tatamiToRaw: f?.tatamiTo ?? null,
    angledRaw: cellOf(f?.angledCeiling),
    variationAxisRaw: variation(1)?.axisName ?? null,
    variationOptsRaw: [1, 2, 3].map((no) => variation(no)?.optionValue ?? null),
    variationImageRaw: variation(1)?.imageName ?? null,
    fsMainImageCells: [image("MAIN", 1), image("MAIN", 2)],
  };
  cache.set(p, values);
  return values;
}
