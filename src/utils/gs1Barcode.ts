import { WarehouseZoneId } from '../types/warehouse';

export interface ProductCategoryOption {
  code: string;
  label: string;
  zoneId: WarehouseZoneId;
  gtinIndicator: string;
  gtinClassNum: string;
}

export const PRODUCT_CATEGORIES: ProductCategoryOption[] = [
  {
    code: 'GD',
    label: 'Hàng tiêu dùng & Gia dụng',
    zoneId: 'normal',
    gtinIndicator: '4',
    gtinClassNum: '4004',
  },
  {
    code: 'TT',
    label: 'Thời trang & Phụ kiện',
    zoneId: 'normal',
    gtinIndicator: '7',
    gtinClassNum: '7007',
  },
  {
    code: 'DT',
    label: 'Thiết bị điện tử',
    zoneId: 'normal',
    gtinIndicator: '8',
    gtinClassNum: '8008',
  },
  {
    code: 'LK',
    label: 'Linh kiện & Thiết bị điện tử',
    zoneId: 'normal',
    gtinIndicator: '3',
    gtinClassNum: '3003',
  },
  {
    code: 'NL',
    label: 'Nguyên vật liệu & Hóa chất',
    zoneId: 'material',
    gtinIndicator: '2',
    gtinClassNum: '2002',
  },
  {
    code: 'BB',
    label: 'Bao bì & Vật tư phụ',
    zoneId: 'material',
    gtinIndicator: '6',
    gtinClassNum: '6006',
  },
  {
    code: 'TP',
    label: 'Thực phẩm & Đồ uống',
    zoneId: 'cold',
    gtinIndicator: '1',
    gtinClassNum: '1001',
  },
  {
    code: 'DL',
    label: 'Dược phẩm & Bảo quản lạnh',
    zoneId: 'cold',
    gtinIndicator: '5',
    gtinClassNum: '5005',
  },
];

export function getCategoriesForZone(zoneId: WarehouseZoneId): ProductCategoryOption[] {
  return PRODUCT_CATEGORIES.filter((c) => c.zoneId === zoneId);
}

export function getCategoryOption(codeOrLabel?: string): ProductCategoryOption {
  const raw = (codeOrLabel || '').trim();
  const found = PRODUCT_CATEGORIES.find(
    (c) => c.code === raw || c.label.toLowerCase() === raw.toLowerCase()
  );
  return found || PRODUCT_CATEGORIES[0];
}

export function getCategoryLabel(codeOrLabel?: string): string {
  if (!codeOrLabel) return 'Chưa phân loại';
  const found = PRODUCT_CATEGORIES.find(
    (c) => c.code === codeOrLabel || c.label.toLowerCase() === codeOrLabel.toLowerCase()
  );
  return found ? `${found.code} — ${found.label}` : codeOrLabel;
}

export function defaultCategoryForZone(zoneId: WarehouseZoneId): string {
  if (zoneId === 'material') return 'NL';
  if (zoneId === 'cold') return 'TP';
  return 'GD';
}

function stripVietnamese(str: string): string {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .trim();
}

export function deriveSkuSlug(itemName: string): string {
  const clean = stripVietnamese(itemName);
  if (!clean) return 'SP';
  const words = clean.split(/[^A-Z0-9]+/).filter(Boolean);
  if (words.length === 0) return 'SP';
  if (words.length === 1) return words[0].slice(0, 4);
  if (words.length === 2) return (words[0].slice(0, 2) + words[1].slice(0, 2)).slice(0, 4);
  return words
    .slice(0, 4)
    .map((w) => w[0])
    .join('')
    .slice(0, 4);
}

/**
 * Generate a deterministic, unique SKU: [CATEGORY]-[PRODUCT_SLUG]-[SEQ]
 * Example: NL-HNPV-001
 */
export function generateSkuCode(
  categoryCode: string,
  itemName: string,
  existingSkus: string[] = []
): string {
  const cat = getCategoryOption(categoryCode).code;
  const slug = deriveSkuSlug(itemName);
  const prefix = `${cat}-${slug}-`;
  let maxSeq = 0;
  for (const s of existingSkus) {
    const upper = (s || '').toUpperCase();
    if (upper.startsWith(prefix)) {
      const n = parseInt(upper.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  let seq = maxSeq + 1;
  let candidate = `${prefix}${String(seq).padStart(3, '0')}`;
  const existingSet = new Set(existingSkus.map((s) => (s || '').toUpperCase()));
  while (existingSet.has(candidate)) {
    seq++;
    candidate = `${prefix}${String(seq).padStart(3, '0')}`;
  }
  return candidate;
}

/**
 * GS1 Modulo-10 Check Digit Calculation (right-to-left weights 3, 1, 3, 1...)
 */
export function computeGs1Mod10CheckDigit(digitsWithoutCheck: string): string {
  let sum = 0;
  let weight = 3;
  for (let i = digitsWithoutCheck.length - 1; i >= 0; i--) {
    const d = parseInt(digitsWithoutCheck[i], 10) || 0;
    sum += d * weight;
    weight = weight === 3 ? 1 : 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return String(check);
}

/**
 * Build valid 14-digit GS1 GTIN-14 from category + SKU using Vietnam prefix 893
 */
export function buildGs1Gtin14(categoryCode: string, skuCode: string): string {
  const cat = getCategoryOption(categoryCode);
  const cleanSku = stripVietnamese(skuCode || 'SKU001');
  let hash = 0;
  for (let i = 0; i < cleanSku.length; i++) {
    hash = (hash * 31 + cleanSku.charCodeAt(i)) % 100000;
  }
  const itemRef = String(hash).padStart(5, '0');
  // 1 (indicator) + 3 (893 VN) + 4 (category) + 5 (SKU item ref) = 13 digits
  const base13 = `${cat.gtinIndicator}893${cat.gtinClassNum}${itemRef}`;
  const checkDigit = computeGs1Mod10CheckDigit(base13);
  return `${base13}${checkDigit}`;
}

export interface Gs1Segment {
  ai: string;
  title: string;
  value: string;
  fixedLength: boolean;
}

export interface Gs1Payload {
  hri: string;
  gtin14: string;
  segments: Gs1Segment[];
}

function sanitizeGs1Alpha(raw: string, maxLen = 20): string {
  return stripVietnamese(raw)
    .replace(/[^A-Z0-9\-\/._]/g, '')
    .slice(0, maxLen);
}

function toGs1YYMMDD(isoDate?: string): string | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  return `${isoDate.slice(2, 4)}${isoDate.slice(5, 7)}${isoDate.slice(8, 10)}`;
}

/**
 * Build structured GS1-128 payload with standard Application Identifiers:
 * - (01) GTIN-14 (fixed 14 digits)
 * - (17) Expiration Date YYMMDD (fixed 6 digits, if available)
 * - (10) Batch / Lot Number (variable length)
 * - (241) Customer/Internal SKU Part Number (variable length)
 */
export function buildGs1128Payload(input: {
  skuCode?: string;
  categoryCode?: string;
  lotNumber?: string;
  expiryDate?: string;
  itemName?: string;
}): Gs1Payload {
  const effCategory = getCategoryOption(input.categoryCode).code;
  const effSku =
    sanitizeGs1Alpha(input.skuCode || '', 20) ||
    generateSkuCode(effCategory, input.itemName || 'SP');
  const gtin14 = buildGs1Gtin14(effCategory, effSku);

  const segments: Gs1Segment[] = [
    {
      ai: '01',
      title: 'GTIN-14 (Mã định danh TM)',
      value: gtin14,
      fixedLength: true,
    },
  ];

  const expYYMMDD = toGs1YYMMDD(input.expiryDate);
  if (expYYMMDD) {
    segments.push({
      ai: '17',
      title: 'Hạn sử dụng (YYMMDD)',
      value: expYYMMDD,
      fixedLength: true,
    });
  }

  const lotClean = sanitizeGs1Alpha(input.lotNumber || '', 20);
  if (lotClean) {
    segments.push({
      ai: '10',
      title: 'Mã lô hàng (Lot/Batch)',
      value: lotClean,
      fixedLength: false,
    });
  }

  segments.push({
    ai: '241',
    title: 'Mã SKU nội bộ',
    value: effSku,
    fixedLength: false,
  });

  const hri = segments.map((s) => `(${s.ai})${s.value}`).join('');
  return { hri, gtin14, segments };
}

/**
 * Standard Code 128 bar-space width patterns (ISO/IEC 15417), values 0..106.
 * Each 6-digit entry = [bar, space, bar, space, bar, space] summing to 11 modules.
 * Entry 106 (Stop) has 7 entries summing to 13 modules.
 */
const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE_B_SWITCH = 100;
const CODE_C_SWITCH = 99;
const FNC1_CODE = 102;
const START_B = 104;
const START_C = 105;
const STOP_CODE = 106;

export interface EncodedBarcode {
  bars: { x: number; w: number }[];
  totalModules: number;
  checksum: number;
  codeCount: number;
}

/**
 * Encode GS1-128 segments into genuine ISO/IEC 15417 Code 128 + FNC1 bars.
 * Uses Code C for numeric runs (>= 4 even digits or fixed numeric AIs) and Code B for alphanumeric values.
 */
export function encodeGs1128(segments: Gs1Segment[]): EncodedBarcode {
  const rawTokens: { type: 'data'; str: string }[] = [];
  segments.forEach((seg, idx) => {
    rawTokens.push({ type: 'data', str: `${seg.ai}${seg.value}` });
    // Per GS1-128 spec: variable-length AI followed by another AI must emit FNC1 separator
    if (!seg.fixedLength && idx < segments.length - 1) {
      rawTokens.push({ type: 'data', str: '\u001D' });
    }
  });

  const combined = rawTokens.map((t) => t.str).join('');
  const codes: number[] = [];

  const isDigitPairAt = (s: string, i: number) =>
    i + 1 < s.length &&
    s.charCodeAt(i) >= 48 &&
    s.charCodeAt(i) <= 57 &&
    s.charCodeAt(i + 1) >= 48 &&
    s.charCodeAt(i + 1) <= 57;

  const countLeadingDigits = (s: string, i: number) => {
    let n = 0;
    while (
      i + n < s.length &&
      s.charCodeAt(i + n) >= 48 &&
      s.charCodeAt(i + n) <= 57
    ) {
      n++;
    }
    return n;
  };

  let mode: 'B' | 'C' = countLeadingDigits(combined, 0) >= 4 ? 'C' : 'B';
  codes.push(mode === 'C' ? START_C : START_B);
  // Mandatory FNC1 right after Start character identifies GS1-128
  codes.push(FNC1_CODE);

  let i = 0;
  while (i < combined.length) {
    const ch = combined[i];
    if (ch === '\u001D') {
      codes.push(FNC1_CODE);
      i++;
      continue;
    }

    if (mode === 'C') {
      if (isDigitPairAt(combined, i)) {
        codes.push(parseInt(combined.slice(i, i + 2), 10));
        i += 2;
      } else {
        codes.push(CODE_B_SWITCH);
        mode = 'B';
      }
    } else {
      const run = countLeadingDigits(combined, i);
      if (run >= 4 && run % 2 === 0) {
        codes.push(CODE_C_SWITCH);
        mode = 'C';
      } else if (run >= 6) {
        // Encode 1 char in B then switch to C on even boundary
        const cc = combined.charCodeAt(i);
        codes.push(cc >= 32 && cc <= 126 ? cc - 32 : 0);
        i++;
      } else {
        const cc = combined.charCodeAt(i);
        codes.push(cc >= 32 && cc <= 126 ? cc - 32 : 0);
        i++;
      }
    }
  }

  // Modulo 103 checksum
  let sum = codes[0];
  for (let pos = 1; pos < codes.length; pos++) {
    sum += codes[pos] * pos;
  }
  const checksum = sum % 103;
  codes.push(checksum);
  codes.push(STOP_CODE);

  // Convert patterns to bar rects with 10-module quiet zone each side
  const quiet = 10;
  let x = quiet;
  const bars: { x: number; w: number }[] = [];

  for (const codeVal of codes) {
    const pat = CODE128_PATTERNS[codeVal] || CODE128_PATTERNS[0];
    for (let k = 0; k < pat.length; k++) {
      const w = parseInt(pat[k], 10);
      if (k % 2 === 0) {
        bars.push({ x, w });
      }
      x += w;
    }
  }

  return {
    bars,
    totalModules: x + quiet,
    checksum,
    codeCount: codes.length,
  };
}
