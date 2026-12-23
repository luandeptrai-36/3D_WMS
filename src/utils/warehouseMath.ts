import * as THREE from 'three';
import {
  AbcClass,
  AsnRecord,
  ColorViewMode,
  CycleCountTask,
  PalletRecord,
  QcStatus,
  SlotCoord,
  StorageType,
  WarehouseLayout,
  WarehouseParams,
  WarehouseRule,
  WarehouseZoneId,
  WarehouseZoneMeta,
} from '../types/warehouse';

/**
 * Master toggle for automatic zone layout synchronization.
 * When true, App automatically syncs rack positions via computeZoneTargetLayout on load,
 * inbound, quick inbound, put-away confirm, outbound, and rack clear events.
 */
export const AUTO_SYNC_ZONE_LAYOUT = true;

export const WAREHOUSE_ZONES: Record<WarehouseZoneId, WarehouseZoneMeta> = {
  normal: {
    id: 'normal',
    label: 'Khu A',
    rule: 'FIFO',
    ruleTitle: 'FIFO (Khu A)',
    ruleDesc:
      'Ưu tiên từ cửa nhập/xuất vào trong (khoang 01 → cuối, cùng khoang điền dãy 01, 02, 03...). Tầng theo phân nhóm ABC (B: tầng dưới, A: tầng giữa, C: tầng trên). Nhập trước xuất trước.',
    defaultStorageType: 'normal',
  },
  material: {
    id: 'material',
    label: 'Khu B',
    rule: 'LIFO',
    ruleTitle: 'LIFO (Khu B)',
    ruleDesc:
      'Xếp từ cửa nhập/xuất vào trong (khoang 01 → cuối, cùng khoang điền dãy 01, 02, 03...). Tầng xếp theo trọng lượng: nặng dưới, nhẹ trên (không dùng ABC chọn tầng). Nhập sau xuất trước.',
    defaultStorageType: 'normal',
  },
  cold: {
    id: 'cold',
    label: 'Khu C',
    rule: 'FEFO',
    ruleTitle: 'FEFO (Khu C)',
    ruleDesc:
      'Hạn sử dụng gần nhất xếp gần cửa (khoang nhỏ), hạn xa xếp sâu hơn (khoang lớn). Tầng theo phân nhóm ABC (B: tầng dưới, A: tầng giữa, C: tầng trên). Hết hạn trước xuất trước.',
    defaultStorageType: 'cold',
  },
};

export const DOC_TYPES_CONFIG = [
  'Hóa đơn GTGT',
  'Phiếu xuất kho',
  'Phiếu nhập kho',
  'Biên bản giao nhận',
  'CO/CQ',
  'Phiếu cân',
] as const;

export const LEVEL_COLORS = [
  0xff7a29,
  0x4d8fb5,
  0xe8b84b,
  0x7fae7a,
  0xb56d9a,
  0x8b9098,
];

export const LOT_STATUS_COLORS = {
  available: 0x5ca46c,
  expiring: 0xe8b84b,
  quarantine: 0xff7a29,
  locked: 0xc94f4f,
};

export const ABC_COLORS: Record<AbcClass, number> = {
  A: 0xff7a29, // Cam nổi bật - Nhóm A (70-80% giá trị, tầng giữa)
  B: 0x4d8fb5, // Xanh thép - Nhóm B (15-25% giá trị, tầng dưới)
  C: 0x707882, // Xám công nghiệp - Nhóm C (5-10% giá trị, tầng trên)
};

export function clamp0(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function fmtVND(v: number): string {
  return Math.round(v || 0).toLocaleString('vi-VN') + ' đ';
}

export function fmtDate(iso?: string): string {
  if (!iso) return '—';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function todayISO(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

export function shiftDaysISO(baseIso: string, deltaDays: number): string {
  const d = new Date((baseIso || todayISO()) + 'T00:00:00');
  d.setDate(d.getDate() + deltaDays);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

export function nowLocalISO(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
}

export function daysBetween(isoStart?: string, isoEnd?: string | null): number | null {
  if (!isoStart) return null;
  const a = new Date(isoStart + 'T00:00:00');
  const b = new Date((isoEnd || todayISO()) + 'T00:00:00');
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}

/**
 * Deterministic chronological sequence key for tie-breaking pallets imported on the same day.
 */
export function getPalletChronoOrder(p: PalletRecord): number {
  if (typeof p.createdAtMs === 'number' && Number.isFinite(p.createdAtMs)) {
    return p.createdAtMs;
  }
  const m = (p.code || '').match(/(\d+)/g);
  if (m && m.length > 0) {
    const tail = parseInt(m[m.length - 1], 10);
    if (Number.isFinite(tail)) return tail;
  }
  return 0;
}

/**
 * Unified FIFO / LIFO / FEFO comparator:
 * - FIFO: Oldest dateIn first, then earliest createdAtMs/code sequence
 * - LIFO: Newest dateIn/mfgDate first, then latest createdAtMs/code sequence
 * - FEFO: Earliest expiry first, then oldest dateIn/createdAtMs
 */
export function comparePalletsByRule(
  a: PalletRecord,
  b: PalletRecord,
  rule: WarehouseRule
): number {
  if (rule === 'FEFO') {
    const expA = a.expiry || '9999-12-31';
    const expB = b.expiry || '9999-12-31';
    if (expA !== expB) return expA.localeCompare(expB);
    const inA = a.dateIn || a.mfgDate || '';
    const inB = b.dateIn || b.mfgDate || '';
    if (inA !== inB) return inA.localeCompare(inB);
    return getPalletChronoOrder(a) - getPalletChronoOrder(b);
  }
  if (rule === 'LIFO') {
    const inA = a.dateIn || a.mfgDate || '';
    const inB = b.dateIn || b.mfgDate || '';
    if (inA !== inB) return inB.localeCompare(inA);
    const mfgA = a.mfgDate || a.dateIn || '';
    const mfgB = b.mfgDate || b.dateIn || '';
    if (mfgA !== mfgB) return mfgB.localeCompare(mfgA);
    return getPalletChronoOrder(b) - getPalletChronoOrder(a);
  }
  // FIFO
  const inA = a.dateIn || a.mfgDate || '';
  const inB = b.dateIn || b.mfgDate || '';
  if (inA !== inB) return inA.localeCompare(inB);
  const mfgA = a.mfgDate || a.dateIn || '';
  const mfgB = b.mfgDate || b.dateIn || '';
  if (mfgA !== mfgB) return mfgA.localeCompare(mfgB);
  return getPalletChronoOrder(a) - getPalletChronoOrder(b);
}

export function getEffectiveQcStatus(p: PalletRecord): QcStatus {
  if (p.qcStatus === 'quarantine') return 'quarantine';
  const today = todayISO();
  if (p.expiry && p.expiry < today) return 'locked';
  if (p.qcStatus === 'locked') return 'locked';
  return 'available';
}

export function palletStatus(p: PalletRecord): {
  out: boolean;
  expiryState: 'none' | 'expiring' | 'expired';
  effectiveQc: QcStatus;
} {
  const out = !!p.dateOut;
  const today = todayISO();
  let expiryState: 'none' | 'expiring' | 'expired' = 'none';
  if (p.expiry) {
    const daysLeft = daysBetween(today, p.expiry);
    if (p.expiry < today) expiryState = 'expired';
    else if (daysLeft !== null && daysLeft <= 60) expiryState = 'expiring';
  }
  const effectiveQc = getEffectiveQcStatus(p);
  return { out, expiryState, effectiveQc };
}

export function deriveProductGroup(itemName: string): string {
  const clean = (itemName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .trim();
  if (!clean) return 'SP';
  const words = clean.split(/[^A-Z0-9]+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 3);
  return words
    .slice(0, 3)
    .map((w) => w[0])
    .join('')
    .slice(0, 4);
}

export function formatYYMMDD(isoDate?: string): string {
  const iso = isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate : todayISO();
  return `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
}

export function nextLotSequenceForDay(
  pallets: PalletRecord[],
  groupCode: string,
  mfgDate?: string
): number {
  const grp = (groupCode || 'SP').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'SP';
  const yymmdd = formatYYMMDD(mfgDate);
  const prefix = `${grp}-${yymmdd}-`;
  let maxSeq = 0;
  for (const p of pallets) {
    if (p.lotNumber && p.lotNumber.toUpperCase().startsWith(prefix)) {
      const tail = parseInt(p.lotNumber.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
  }
  return maxSeq + 1;
}

/**
 * Standard Lot Code format:
 * Mã lô = Mã sản phẩm + Ngày sản xuất (YYMMDD) + Số thứ tự lô (001)
 * VD: PVC-261215-001
 */
export function generateStandardLotCode(
  productGroup: string,
  mfgDate?: string,
  seq = 1
): string {
  const grp = (productGroup || 'SP').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'SP';
  const yymmdd = formatYYMMDD(mfgDate);
  const seqStr = String(Math.max(1, seq)).padStart(3, '0');
  return `${grp}-${yymmdd}-${seqStr}`;
}

export interface AbcGroupStat {
  count: number;
  itemPct: number;
  value: number;
  valuePct: number;
}

export interface AbcAnalysisResult {
  classMap: Map<string, AbcClass>;
  lotValueMap?: Map<string, number>;
  lotValuePctMap?: Map<string, number>;
  totalValue: number;
  totalItems: number;
  summary: Record<AbcClass, AbcGroupStat>;
}

function getAbcGroupKey(p: PalletRecord): string {
  const lot = (p.lotNumber || '').trim().toUpperCase();
  const sku = (p.skuCode || p.name || '').trim().toUpperCase();
  if (lot) return `LOT:${lot}|${sku}`;
  const batch = (p.parentBatch || '').trim().toUpperCase();
  if (batch) return `BATCH:${batch}`;
  if (p.skuCode && p.skuCode.trim()) return `SKU:${p.skuCode.trim().toUpperCase()}`;
  return `ID:${p.id}`;
}

/**
 * ABC Analysis (80/20 Pareto rule) across in-stock pallets, grouped by lot/SKU so pallets
 * belonging to the same product/lot always share the same ABC class instead of splitting
 * across tier bands when a cumulative threshold falls mid-lot:
 * - Nhóm A: Top items accounting for ~70-80% of total value -> Tầng giữa
 * - Nhóm B: Middle items accounting for ~15-25% of value -> Tầng dưới
 * - Nhóm C: Remaining ~5-10% of value -> Tầng trên
 */
export function computeAbcClassification(pallets: PalletRecord[]): AbcAnalysisResult {
  const inStock = pallets.filter((p) => !p.dateOut && !p.staged && p.putAwayVerified !== false);
  const classMap = new Map<string, AbcClass>();
  const lotValueMap = new Map<string, number>();
  const lotValuePctMap = new Map<string, number>();

  const summary: Record<AbcClass, AbcGroupStat> = {
    A: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
    B: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
    C: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
  };

  if (inStock.length === 0) {
    return { classMap, lotValueMap, lotValuePctMap, totalValue: 0, totalItems: 0, summary };
  }

  const groupMap = new Map<string, { items: Array<{ pallet: PalletRecord; value: number }>; value: number }>();
  let totalValue = 0;
  for (const p of inStock) {
    const value = Math.max(0, (p.qty || 0) * (p.price || 0));
    totalValue += value;
    const key = getAbcGroupKey(p);
    let grp = groupMap.get(key);
    if (!grp) {
      grp = { items: [], value: 0 };
      groupMap.set(key, grp);
    }
    grp.items.push({ pallet: p, value });
    grp.value += value;
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => b.value - a.value);
  const totalItems = inStock.length;
  const totalGroups = groups.length;

  let runningVal = 0;
  groups.forEach((group, idx) => {
    let groupCls: AbcClass;
    if (totalValue <= 0) {
      const rankPct = (idx + 1) / totalGroups;
      groupCls = rankPct <= 0.2 ? 'A' : rankPct <= 0.5 ? 'B' : 'C';
    } else {
      const prevRatio = runningVal / totalValue;
      if (idx === 0 || prevRatio < 0.78) {
        groupCls = 'A';
      } else if (prevRatio < 0.94) {
        groupCls = 'B';
      } else {
        groupCls = 'C';
      }
    }
    runningVal += group.value;

    const groupPct = totalValue > 0 ? (group.value / totalValue) * 100 : 0;
    for (const entry of group.items) {
      const cls: AbcClass = groupCls;
      classMap.set(entry.pallet.id, cls);
      lotValueMap.set(entry.pallet.id, group.value);
      lotValuePctMap.set(entry.pallet.id, groupPct);
      summary[cls].count += 1;
      summary[cls].value += entry.value;
    }
  });

  (['A', 'B', 'C'] as AbcClass[]).forEach((cls) => {
    summary[cls].itemPct = totalItems > 0 ? (summary[cls].count / totalItems) * 100 : 0;
    summary[cls].valuePct = totalValue > 0 ? (summary[cls].value / totalValue) * 100 : 0;
  });

  return { classMap, lotValueMap, lotValuePctMap, totalValue, totalItems, summary };
}

export function getPalletCargoColorHex(
  p: PalletRecord,
  lvl: number,
  colorMode: ColorViewMode,
  abcClass?: AbcClass
): number {
  if (colorMode === 'level') {
    return LEVEL_COLORS[lvl % LEVEL_COLORS.length];
  }
  if (colorMode === 'abc') {
    const cls = abcClass || 'C';
    return ABC_COLORS[cls];
  }
  const st = palletStatus(p);
  if (st.effectiveQc === 'locked' || st.expiryState === 'expired') {
    return LOT_STATUS_COLORS.locked;
  }
  if (st.effectiveQc === 'quarantine') {
    return LOT_STATUS_COLORS.quarantine;
  }
  if (st.expiryState === 'expiring') {
    return LOT_STATUS_COLORS.expiring;
  }
  return LOT_STATUS_COLORS.available;
}

export function numberToLetters(n: number): string {
  let s = '';
  let val = n;
  while (val > 0) {
    const m = (val - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    val = Math.floor((val - 1) / 26);
  }
  return s || 'A';
}

export function lettersToNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

export function computeRowLayout(
  usable: number,
  d: number,
  aisle: number
): { offsets: number[]; A: number; note: string | null } {
  if (d <= 0 || usable < d - 1e-9) {
    return { offsets: [], A: 0, note: 'không đủ chỗ' };
  }
  if (usable < 2 * d - 1e-9) {
    return { offsets: [0], A: 0, note: 'chỉ đủ 1 dãy đơn' };
  }
  if (usable < 2 * d + aisle - 1e-9) {
    return { offsets: [0, usable - d], A: 0, note: 'chỉ đủ 2 dãy đơn' };
  }
  const A = Math.max(
    0,
    Math.floor((usable - aisle - 2 * d) / (2 * d + aisle) + 1e-9)
  );
  const offsets = [0];
  let cursor = d;
  for (let i = 0; i < A; i++) {
    cursor += aisle;
    offsets.push(cursor);
    cursor += d;
    offsets.push(cursor);
    cursor += d;
  }
  cursor += aisle;
  offsets.push(cursor);
  return { offsets, A, note: null };
}

export function computeLayout(p: WarehouseParams): WarehouseLayout {
  const usableL = Math.max(0, p.L - 2 * p.wallGap);
  const usableW = Math.max(0, p.W - 2 * p.wallGap);
  const usableH = Math.max(0, p.H - p.topGap);
  const alongLength = p.orientation === 'length';
  const rowDirUsable = alongLength ? usableL : usableW;
  const spacingUsable = alongLength ? usableW : usableL;

  const perRow = p.plL > 0 ? Math.floor(rowDirUsable / p.plL) : 0;
  const rowLayout = computeRowLayout(spacingUsable, p.plW, p.aisle);
  const numRows = rowLayout.offsets.length;
  const levelPitch = p.plH + p.lvlGap;
  const levels = levelPitch > 0 ? Math.floor(usableH / levelPitch) : 0;
  const total = perRow * numRows * levels;

  return {
    perRow,
    numRows,
    levels,
    total,
    rowOffsets: rowLayout.offsets,
    A: rowLayout.A,
    note: rowLayout.note,
    usableL,
    usableW,
    usableH,
    spacingUsable,
    alongLength,
  };
}

export function slotIndexToRCL(idx: number, layout: WarehouseLayout): SlotCoord {
  const rowsPerLevel = layout.numRows * layout.perRow;
  if (rowsPerLevel <= 0) return { row: 0, col: 0, lvl: 0 };
  const lvl = Math.floor(idx / rowsPerLevel);
  const rem = idx % rowsPerLevel;
  const row = Math.floor(rem / layout.perRow);
  const col = rem % layout.perRow;
  return { row, col, lvl };
}

export function rclToSlotIndex(
  row: number,
  col: number,
  lvl: number,
  layout: WarehouseLayout
): number {
  const rowsPerLevel = layout.numRows * layout.perRow;
  return lvl * rowsPerLevel + row * layout.perRow + col;
}

export function getZoneCodeLetter(zoneId?: WarehouseZoneId): 'A' | 'B' | 'C' {
  if (zoneId === 'material') return 'B';
  if (zoneId === 'cold') return 'C';
  return 'A';
}

export function locLabel(
  row: number,
  col: number,
  lvl: number,
  zoneOrCode: WarehouseZoneId | string = 'A'
): string {
  const zoneLetter =
    zoneOrCode === 'normal'
      ? 'A'
      : zoneOrCode === 'material'
      ? 'B'
      : zoneOrCode === 'cold'
      ? 'C'
      : (zoneOrCode || 'A').toString().trim().toUpperCase().slice(0, 1) || 'A';
  const r = String(row + 1).padStart(2, '0');
  const c = String(col + 1).padStart(2, '0');
  const l = String(lvl + 1).padStart(2, '0');
  return `${zoneLetter}-${r}-${c}-${l}`;
}

/**
 * Converts a legacy location label (e.g. "A1-T1", "A1-T4", "B2-T1") to the new
 * "[Khu]-[Dãy]-[Khoang]-[Tầng]" format (e.g. "A-01-01-01").
 * Non-slot text (e.g. "Bãi xe nhập / xuất", "Kiểm định QC") is returned unchanged.
 */
export function normalizeLegacyLocLabel(
  raw: string | undefined,
  zoneId: WarehouseZoneId = 'normal'
): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const zoneLetter = getZoneCodeLetter(zoneId);
  const newMatch = trimmed.match(/^([A-Za-z])-(\d{1,2})-(\d{1,2})-(\d{1,2})$/);
  if (newMatch) {
    const r = String(parseInt(newMatch[2], 10)).padStart(2, '0');
    const c = String(parseInt(newMatch[3], 10)).padStart(2, '0');
    const l = String(parseInt(newMatch[4], 10)).padStart(2, '0');
    return `${newMatch[1].toUpperCase()}-${r}-${c}-${l}`;
  }
  const oldMatch = trimmed.match(/^([A-Za-z]+)\s*-?\s*(\d+)\s*-\s*[Tt]\s*(\d+)$/);
  if (oldMatch) {
    const rowIdx = lettersToNumber(oldMatch[1]) - 1;
    const colIdx = parseInt(oldMatch[2], 10) - 1;
    const lvlIdx = parseInt(oldMatch[3], 10) - 1;
    if (rowIdx >= 0 && colIdx >= 0 && lvlIdx >= 0) {
      return locLabel(rowIdx, colIdx, lvlIdx, zoneLetter);
    }
  }
  return trimmed;
}

export function palletWorldPos(
  row: number,
  col: number,
  lvl: number,
  p: WarehouseParams,
  layout: WarehouseLayout,
  out = new THREE.Vector3()
): THREE.Vector3 {
  const y = lvl * (p.plH + p.lvlGap) + p.plH / 2;
  let x = 0;
  let z = 0;
  const offset = layout.rowOffsets[row] ?? 0;
  if (layout.alongLength) {
    x = p.wallGap + col * p.plL + p.plL / 2;
    z = p.wallGap + offset + p.plW / 2;
  } else {
    z = p.wallGap + col * p.plL + p.plL / 2;
    x = p.wallGap + offset + p.plW / 2;
  }
  return out.set(x, y, z);
}

export function getAisleOffsetForRow(
  row: number,
  p: WarehouseParams,
  layout: WarehouseLayout
): number {
  const d = p.plW;
  const rowOffset = layout.rowOffsets[row] ?? 0;
  if (layout.numRows <= 1) {
    return p.wallGap + rowOffset + d + p.aisle * 0.5;
  }
  if (row === 0) {
    return p.wallGap + rowOffset + d + p.aisle * 0.5;
  }
  if (row === layout.numRows - 1) {
    return p.wallGap + rowOffset - p.aisle * 0.5;
  }
  if (row % 2 === 1) {
    return p.wallGap + rowOffset - p.aisle * 0.5;
  }
  return p.wallGap + rowOffset + d + p.aisle * 0.5;
}

export function getDockWorldPos(p: WarehouseParams, layout: WarehouseLayout): THREE.Vector3 {
  if (layout.alongLength) {
    return new THREE.Vector3(-Math.max(4.0, p.plL * 2.8), p.plH / 2, p.W * 0.5);
  }
  return new THREE.Vector3(p.L * 0.5, p.plH / 2, -Math.max(4.0, p.plL * 2.8));
}

export const LIFO_WEIGHT_WARNING =
  'Hệ thống đã tự động đồng bộ lại kệ theo nguyên tắc nặng dưới nhẹ trên.';

export function getPalletWeight(p: PalletRecord): number {
  return Math.max(0, (p.qty || 0) * (p.unitWeight || 0));
}

/**
 * Value-group key for clustering similar pallets in the same rack row along consecutive columns.
 * Currently defined as: same product (skuCode, or name if skuCode is missing) + same unit price.
 */
export function getValueGroupKey(p: PalletRecord): string {
  const productKey = (p.skuCode || p.name || '').trim().toUpperCase();
  const unitPrice = Number.isFinite(p.price) ? Math.round(p.price * 100) / 100 : 0;
  return `${productKey}|${unitPrice}`;
}

/**
 * Splits rack tiers into 3 ABC bands (0-indexed: 0 = tầng 01 thấp nhất):
 * - B: tầng dưới (tầng 01)
 * - A: tầng giữa (các tầng giữa; nếu <= 2 tầng thì dùng tầng thấp)
 * - C: tầng trên (tầng cao nhất)
 */
export function getAbcLevelBands(totalLevels: number): Record<AbcClass, number[]> {
  if (totalLevels <= 0) return { A: [], B: [], C: [] };
  if (totalLevels === 1) return { A: [0], B: [0], C: [0] };
  if (totalLevels === 2) return { A: [0], B: [0], C: [1] };
  const middle: number[] = [];
  for (let l = 1; l < totalLevels - 1; l++) middle.push(l);
  return {
    B: [0],
    A: middle,
    C: [totalLevels - 1],
  };
}

function getPrimaryBandLevelCount(
  totalLevels: number,
  abcClass: AbcClass,
  storageType: StorageType
): number {
  if (totalLevels <= 0) return 0;
  if (storageType === 'fragile') return 1;
  if (totalLevels <= 2) return 1;
  return Math.max(1, getAbcLevelBands(totalLevels)[abcClass].length);
}

/**
 * Returns level order by ABC band with overflow priority:
 * - A -> B -> C
 * - B -> A -> C
 * - C -> A -> B
 * Fragile cargo always prefers lowest tiers first.
 */
function getOrderedLevelsForAbc(
  totalLevels: number,
  abcClass: AbcClass,
  storageType: StorageType
): number[] {
  if (totalLevels <= 0) return [];
  if (storageType === 'fragile') {
    return Array.from({ length: totalLevels }, (_, l) => l);
  }
  if (totalLevels === 1) return [0];
  if (totalLevels === 2) {
    return abcClass === 'C' ? [1, 0] : [0, 1];
  }
  const bands = getAbcLevelBands(totalLevels);
  if (abcClass === 'A') return [...bands.A, ...bands.B, ...bands.C];
  if (abcClass === 'B') return [...bands.B, ...bands.A, ...bands.C];
  return [...bands.C, ...bands.A, ...bands.B];
}

/**
 * Generates ordered slot indices following the zone rule:
 * - FIFO (Khu A): tầng theo dải ABC (B dưới, A giữa, C trên), mỗi tầng dãy 01 -> cuối, khoang 01 -> cuối.
 * - LIFO (Khu B): KHÔNG dùng ABC chọn tầng; tầng thấp -> cao, khoang 01 -> cuối, dãy 01 -> cuối.
 * - FEFO (Khu C): khoang 01 -> cuối (gần cửa -> sâu), tầng theo dải ABC (B dưới, A giữa, C trên), dãy 01 -> cuối.
 */
function buildOrderedSlotCandidates(
  layout: WarehouseLayout,
  storageType: StorageType,
  zoneRule: WarehouseRule,
  abcClass: AbcClass = 'B'
): number[] {
  if (layout.total <= 0) return [];

  const colAsc = Array.from({ length: layout.perRow }, (_, c) => c);
  const rowAsc = Array.from({ length: layout.numRows }, (_, r) => r);
  const lvlAsc = Array.from({ length: layout.levels }, (_, l) => l);
  const orderedLevels = getOrderedLevelsForAbc(layout.levels, abcClass, storageType);

  const result: number[] = [];

  if (zoneRule === 'FEFO') {
    for (const col of colAsc) {
      for (const lvl of orderedLevels) {
        for (const row of rowAsc) {
          result.push(rclToSlotIndex(row, col, lvl, layout));
        }
      }
    }
    return result;
  }

  if (zoneRule === 'LIFO') {
    for (const lvl of lvlAsc) {
      for (const col of colAsc) {
        for (const row of rowAsc) {
          result.push(rclToSlotIndex(row, col, lvl, layout));
        }
      }
    }
    return result;
  }

  // FIFO
  for (const lvl of orderedLevels) {
    for (const row of rowAsc) {
      for (const col of colAsc) {
        result.push(rclToSlotIndex(row, col, lvl, layout));
      }
    }
  }
  return result;
}

export interface PutAwaySuggestion {
  slotIndex: number | null;
  warning: string | null;
}

interface GroupPlacementStats {
  row: number;
  lvl: number;
  minCol: number;
  maxCol: number;
  count: number;
}

function collectGroupStatsOnRack(
  groupKey: string,
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  existingPallets?: PalletRecord[],
  slotAssignments?: Map<string, number>,
  matchExpiry?: string
): GroupPlacementStats[] {
  if (!groupKey || !existingPallets || existingPallets.length === 0) return [];
  const byRowLvl = new Map<string, GroupPlacementStats>();
  const normTargetExp =
    matchExpiry !== undefined
      ? matchExpiry && matchExpiry.trim()
        ? matchExpiry.trim()
        : '9999-12-31'
      : null;

  for (const p of existingPallets) {
    if (p.dateOut || p.staged) continue;
    if (getValueGroupKey(p) !== groupKey) continue;
    if (normTargetExp !== null) {
      const pExp = p.expiry && p.expiry.trim() ? p.expiry.trim() : '9999-12-31';
      if (pExp !== normTargetExp) continue;
    }
    const sIdx = slotAssignments ? slotAssignments.get(p.id) : p.slotIndex;
    if (typeof sIdx !== 'number' || sIdx < 0 || sIdx >= layout.total) continue;
    if (!usedSlots.has(sIdx)) continue;
    const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
    const key = `${row}:${lvl}`;
    const existing = byRowLvl.get(key);
    if (!existing) {
      byRowLvl.set(key, { row, lvl, minCol: col, maxCol: col, count: 1 });
    } else {
      if (col < existing.minCol) existing.minCol = col;
      if (col > existing.maxCol) existing.maxCol = col;
      existing.count += 1;
    }
  }
  return Array.from(byRowLvl.values());
}

/**
 * Finds the best contiguous horizontal run (same row & level, consecutive columns)
 * for a batch of `count` pallets belonging to a group with no existing slots on that level.
 * Prefers completely empty (row, lvl) rows in the primary ABC band first so distinct value
 * groups get their own dedicated rows when available.
 */
function findBestRowRunForNewGroup(
  count: number,
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  orderedLevels: number[],
  primaryBandCount: number,
  minCol = 0,
  maxCol = layout.perRow - 1
): number[] | null {
  if (count <= 0 || layout.total <= 0 || minCol > maxCol) return null;

  const isRowLvlEmpty = (row: number, lvl: number): boolean => {
    for (let c = 0; c < layout.perRow; c++) {
      if (usedSlots.has(rclToSlotIndex(row, c, lvl, layout))) return false;
    }
    return true;
  };

  const findRunOnRowLvl = (
    row: number,
    lvl: number,
    needed: number
  ): { slots: number[]; startCol: number } | null => {
    let runStart = -1;
    let runLen = 0;
    for (let c = minCol; c <= maxCol; c++) {
      const sIdx = rclToSlotIndex(row, c, lvl, layout);
      if (!usedSlots.has(sIdx)) {
        if (runLen === 0) runStart = c;
        runLen += 1;
        if (runLen === needed) {
          const slots: number[] = [];
          for (let k = 0; k < needed; k++) {
            slots.push(rclToSlotIndex(row, runStart + k, lvl, layout));
          }
          return { slots, startCol: runStart };
        }
      } else {
        runStart = -1;
        runLen = 0;
      }
    }
    return null;
  };

  const findLongestRunOnRowLvl = (
    row: number,
    lvl: number
  ): { slots: number[]; len: number; startCol: number } => {
    let bestStart = -1;
    let bestLen = 0;
    let curStart = -1;
    let curLen = 0;
    for (let c = minCol; c <= maxCol; c++) {
      const sIdx = rclToSlotIndex(row, c, lvl, layout);
      if (!usedSlots.has(sIdx)) {
        if (curLen === 0) curStart = c;
        curLen += 1;
        if (curLen > bestLen) {
          bestLen = curLen;
          bestStart = curStart;
        }
      } else {
        curStart = -1;
        curLen = 0;
      }
    }
    const slots: number[] = [];
    for (let k = 0; k < bestLen; k++) {
      slots.push(rclToSlotIndex(row, bestStart + k, lvl, layout));
    }
    return { slots, len: bestLen, startCol: bestStart };
  };

  const primaryLevels = orderedLevels.slice(0, primaryBandCount);
  const overflowLevels = orderedLevels.slice(primaryBandCount);

  const searchBand = (levels: number[]): number[] | null => {
    // Pass 1: completely empty (row, lvl) with enough contiguous free columns (nearest dock)
    for (const lvl of levels) {
      for (let r = 0; r < layout.numRows; r++) {
        if (!isRowLvlEmpty(r, lvl)) continue;
        const found = findRunOnRowLvl(r, lvl, Math.min(count, maxCol - minCol + 1));
        if (found) return found.slots;
      }
    }
    // Pass 2: any (row, lvl) with enough contiguous free columns (nearest dock)
    for (const lvl of levels) {
      for (let r = 0; r < layout.numRows; r++) {
        const found = findRunOnRowLvl(r, lvl, count);
        if (found) return found.slots;
      }
    }
    // Pass 3: (row, lvl) with longest contiguous free run
    let best: { slots: number[]; len: number; startCol: number } | null = null;
    for (const lvl of levels) {
      for (let r = 0; r < layout.numRows; r++) {
        const cand = findLongestRunOnRowLvl(r, lvl);
        if (cand.len === 0) continue;
        if (
          !best ||
          cand.len > best.len ||
          (cand.len === best.len && cand.startCol < best.startCol)
        ) {
          best = cand;
        }
      }
    }
    return best && best.slots.length > 0 ? best.slots : null;
  };

  return searchBand(primaryLevels) || searchBand(overflowLevels);
}

/**
 * Picks an adjacent free slot in the same (row, lvl) as existing group pallets
 * (preferring immediately after farthest-from-dock col, then immediately before nearest-to-dock col,
 * then closest free col in that same row/level).
 */
function findAdjacentSlotInGroupRows(
  stats: GroupPlacementStats[],
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  orderedLevels: number[],
  minCol = 0,
  maxCol = layout.perRow - 1
): number | null {
  if (stats.length === 0 || minCol > maxCol) return null;
  const lvlRank = new Map<number, number>();
  orderedLevels.forEach((l, i) => lvlRank.set(l, i));

  const sortedStats = [...stats].sort((a, b) => {
    const ra = lvlRank.get(a.lvl) ?? 999;
    const rb = lvlRank.get(b.lvl) ?? 999;
    if (ra !== rb) return ra - rb;
    return a.row - b.row;
  });

  // 1) Try same (row, lvl): maxCol+1, then minCol-1, then closest free col in same (row, lvl)
  for (const st of sortedStats) {
    const afterCol = st.maxCol + 1;
    if (afterCol >= minCol && afterCol <= maxCol) {
      const sIdx = rclToSlotIndex(st.row, afterCol, st.lvl, layout);
      if (!usedSlots.has(sIdx)) return sIdx;
    }
    const beforeCol = st.minCol - 1;
    if (beforeCol >= minCol && beforeCol <= maxCol) {
      const sIdx = rclToSlotIndex(st.row, beforeCol, st.lvl, layout);
      if (!usedSlots.has(sIdx)) return sIdx;
    }
    let bestCol = -1;
    let bestDist = Infinity;
    for (let c = minCol; c <= maxCol; c++) {
      const sIdx = rclToSlotIndex(st.row, c, st.lvl, layout);
      if (usedSlots.has(sIdx)) continue;
      const dist = Math.min(Math.abs(c - st.maxCol), Math.abs(c - st.minCol));
      if (dist < bestDist) {
        bestDist = dist;
        bestCol = c;
      }
    }
    if (bestCol >= 0) return rclToSlotIndex(st.row, bestCol, st.lvl, layout);
  }

  // 2) If group's own row(s) are full on their level, try adjacent rows on the same level
  for (const st of sortedStats) {
    const adjRows = Array.from({ length: layout.numRows }, (_, r) => r)
      .filter((r) => r !== st.row)
      .sort((a, b) => {
        const da = Math.abs(a - st.row);
        const db = Math.abs(b - st.row);
        if (da !== db) return da - db;
        return a - b;
      });
    for (const r of adjRows) {
      for (let c = minCol; c <= maxCol; c++) {
        const sIdx = rclToSlotIndex(r, c, st.lvl, layout);
        if (!usedSlots.has(sIdx)) return sIdx;
      }
    }
  }

  return null;
}

/**
 * Internal single-pallet slot selector used by computeZoneTargetLayout.
 */
function pickSingleSlotInternal(
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  storageType: StorageType = 'normal',
  zoneRule: WarehouseRule = 'FIFO',
  abcClass: AbcClass = 'B',
  expiryDate?: string,
  existingPallets?: PalletRecord[],
  slotAssignments?: Map<string, number>,
  palletWeight?: number,
  valueGroupKey?: string
): PutAwaySuggestion {
  const candidates = buildOrderedSlotCandidates(layout, storageType, zoneRule, abcClass);
  if (candidates.length === 0) return { slotIndex: null, warning: null };
  const orderedLevels = getOrderedLevelsForAbc(layout.levels, abcClass, storageType);
  const primaryBandCount = getPrimaryBandLevelCount(layout.levels, abcClass, storageType);

  // Khu B (LIFO): weight-based stacking (heavy below, light above) is mandatory;
  // value-group clustering only chooses among valid slots (preferring same row as group).
  if (zoneRule === 'LIFO') {
    const hasNewWeight = typeof palletWeight === 'number' && Number.isFinite(palletWeight);
    const newWeight = hasNewWeight ? Math.max(0, palletWeight!) : null;
    const groupRows = valueGroupKey
      ? new Set(
          collectGroupStatsOnRack(valueGroupKey, layout, usedSlots, existingPallets, slotAssignments).map(
            (s) => s.row
          )
        )
      : new Set<number>();

    if (newWeight !== null && existingPallets && existingPallets.length > 0) {
      const weightBySlot = new Map<number, number>();
      for (const p of existingPallets) {
        if (p.dateOut || p.staged) continue;
        const sIdx = slotAssignments ? slotAssignments.get(p.id) : p.slotIndex;
        if (typeof sIdx !== 'number' || !usedSlots.has(sIdx)) continue;
        weightBySlot.set(sIdx, getPalletWeight(p));
      }

      const validSlots: number[] = [];
      for (const idx of candidates) {
        if (usedSlots.has(idx)) continue;
        const { row, col, lvl } = slotIndexToRCL(idx, layout);

        // (1) Tier 01, or tier directly below is occupied with weight >= newWeight
        let belowOk = lvl === 0;
        if (!belowOk) {
          const belowIdx = rclToSlotIndex(row, col, lvl - 1, layout);
          const belowW = weightBySlot.get(belowIdx);
          belowOk = typeof belowW === 'number' && belowW >= newWeight;
        }
        if (!belowOk) continue;

        // (2) If tier directly above is occupied, its pallet must be <= newWeight
        let aboveOk = true;
        if (lvl + 1 < layout.levels) {
          const aboveIdx = rclToSlotIndex(row, col, lvl + 1, layout);
          if (usedSlots.has(aboveIdx)) {
            const aboveW = weightBySlot.get(aboveIdx);
            aboveOk = typeof aboveW === 'number' && aboveW <= newWeight;
          }
        }
        if (aboveOk) validSlots.push(idx);
      }

      if (validSlots.length > 0) {
        if (groupRows.size > 0) {
          const groupMatch = validSlots.find((sIdx) =>
            groupRows.has(slotIndexToRCL(sIdx, layout).row)
          );
          if (typeof groupMatch === 'number') {
            return { slotIndex: groupMatch, warning: null };
          }
        }
        return { slotIndex: validSlots[0], warning: null };
      }

      // Fallback: lowest, closest-to-door, non-floating free slot + warning
      for (const idx of candidates) {
        if (usedSlots.has(idx)) continue;
        const { row, col, lvl } = slotIndexToRCL(idx, layout);
        const nonFloating =
          lvl === 0 || usedSlots.has(rclToSlotIndex(row, col, lvl - 1, layout));
        if (nonFloating) {
          return { slotIndex: idx, warning: LIFO_WEIGHT_WARNING };
        }
      }

      // Last resort if all non-floating slots are occupied
      for (const idx of candidates) {
        if (!usedSlots.has(idx)) {
          return { slotIndex: idx, warning: LIFO_WEIGHT_WARNING };
        }
      }
      return { slotIndex: null, warning: null };
    }

    // Without weight info, still avoid floating slots (preferring same row as group)
    const nonFloatingSlots = candidates.filter((idx) => {
      if (usedSlots.has(idx)) return false;
      const { row, col, lvl } = slotIndexToRCL(idx, layout);
      return lvl === 0 || usedSlots.has(rclToSlotIndex(row, col, lvl - 1, layout));
    });
    if (nonFloatingSlots.length > 0) {
      if (groupRows.size > 0) {
        const match = nonFloatingSlots.find((sIdx) =>
          groupRows.has(slotIndexToRCL(sIdx, layout).row)
        );
        if (typeof match === 'number') return { slotIndex: match, warning: null };
      }
      return { slotIndex: nonFloatingSlots[0], warning: null };
    }
  }

  // Khu C (FEFO): expiry determines khoang (col), ABC determines tier (lvl).
  // Same-group + same-expiry pallets are clustered adjacently in the same row when valid.
  if (zoneRule === 'FEFO' && existingPallets && existingPallets.length > 0) {
    const newExp = expiryDate && expiryDate.trim() ? expiryDate.trim() : '9999-12-31';
    let maxEarlierCol = -1;
    let minLaterCol = layout.perRow;
    let hasPositioned = false;

    for (const p of existingPallets) {
      if (p.dateOut || p.staged) continue;
      const sIdx = slotAssignments ? slotAssignments.get(p.id) : p.slotIndex;
      if (typeof sIdx !== 'number' || sIdx < 0 || sIdx >= layout.total) continue;
      if (!usedSlots.has(sIdx)) continue;
      const { col: pCol } = slotIndexToRCL(sIdx, layout);
      const pExp = p.expiry && p.expiry.trim() ? p.expiry.trim() : '9999-12-31';
      hasPositioned = true;
      if (pExp < newExp && pCol > maxEarlierCol) {
        maxEarlierCol = pCol;
      } else if (pExp > newExp && pCol < minLaterCol) {
        minLaterCol = pCol;
      }
    }

    if (hasPositioned) {
      const validMinCol = maxEarlierCol + 1;
      const validMaxCol = minLaterCol - 1;

      if (validMinCol <= validMaxCol) {
        if (valueGroupKey) {
          // Prefer same value group + same expiry in same row first
          const sameExpStats = collectGroupStatsOnRack(
            valueGroupKey,
            layout,
            usedSlots,
            existingPallets,
            slotAssignments,
            expiryDate || ''
          );
          const sameExpAdj = findAdjacentSlotInGroupRows(
            sameExpStats,
            layout,
            usedSlots,
            orderedLevels,
            validMinCol,
            validMaxCol
          );
          if (sameExpAdj !== null) return { slotIndex: sameExpAdj, warning: null };

          // Next prefer same value group (any expiry) in same row within valid FEFO cols
          const anyExpStats = collectGroupStatsOnRack(
            valueGroupKey,
            layout,
            usedSlots,
            existingPallets,
            slotAssignments
          );
          if (anyExpStats.length > 0) {
            const lvlRank = new Map<number, number>();
            orderedLevels.forEach((l, i) => lvlRank.set(l, i));
            const sortedAny = [...anyExpStats].sort((a, b) => {
              const ra = lvlRank.get(a.lvl) ?? 999;
              const rb = lvlRank.get(b.lvl) ?? 999;
              return ra !== rb ? ra - rb : a.row - b.row;
            });
            for (const st of sortedAny) {
              for (let c = validMinCol; c <= validMaxCol; c++) {
                const sIdx = rclToSlotIndex(st.row, c, st.lvl, layout);
                if (!usedSlots.has(sIdx)) return { slotIndex: sIdx, warning: null };
              }
            }
          }
        }

        // Standard FEFO pass 1: strictly between earlier and later columns
        for (const sIdx of candidates) {
          if (usedSlots.has(sIdx)) continue;
          const { col } = slotIndexToRCL(sIdx, layout);
          if (col >= validMinCol && col <= validMaxCol) {
            return { slotIndex: sIdx, warning: null };
          }
        }
      }

      // Pass 2: no strictly-between column available -> nearest free column (prefer same group row)
      const targetCol =
        maxEarlierCol >= 0 && minLaterCol < layout.perRow
          ? (maxEarlierCol + minLaterCol) / 2
          : maxEarlierCol >= 0
          ? Math.min(layout.perRow - 1, maxEarlierCol + 1)
          : minLaterCol < layout.perRow
          ? Math.max(0, minLaterCol - 1)
          : 0;

      const groupRows = valueGroupKey
        ? new Set(
            collectGroupStatsOnRack(
              valueGroupKey,
              layout,
              usedSlots,
              existingPallets,
              slotAssignments
            ).map((s) => s.row)
          )
        : new Set<number>();

      let bestSlot: number | null = null;
      let bestDist = Infinity;
      let bestGroupMatch = false;
      for (const sIdx of candidates) {
        if (usedSlots.has(sIdx)) continue;
        const { row, col } = slotIndexToRCL(sIdx, layout);
        const dist = Math.abs(col - targetCol);
        const isGroupMatch = groupRows.has(row);
        if (
          dist < bestDist ||
          (dist === bestDist && isGroupMatch && !bestGroupMatch)
        ) {
          bestDist = dist;
          bestSlot = sIdx;
          bestGroupMatch = isGroupMatch;
        }
      }
      return { slotIndex: bestSlot, warning: null };
    }
  }

  // Khu A (FIFO): value-group clustering along consecutive columns inside the same row
  if (zoneRule === 'FIFO') {
    if (valueGroupKey && existingPallets && existingPallets.length > 0) {
      const stats = collectGroupStatsOnRack(
        valueGroupKey,
        layout,
        usedSlots,
        existingPallets,
        slotAssignments
      );
      if (stats.length > 0) {
        const adj = findAdjacentSlotInGroupRows(stats, layout, usedSlots, orderedLevels);
        if (adj !== null) return { slotIndex: adj, warning: null };
      }
    }

    // New group (or no existing slots): prefer dedicated empty row first, starting from khoang 01
    const run = findBestRowRunForNewGroup(
      1,
      layout,
      usedSlots,
      orderedLevels,
      primaryBandCount
    );
    if (run && run.length > 0) return { slotIndex: run[0], warning: null };
  }

  for (const idx of candidates) {
    if (!usedSlots.has(idx)) return { slotIndex: idx, warning: null };
  }
  return { slotIndex: null, warning: null };
}

/**
 * Single source of truth for rack slot placement in a zone.
 * - Recomputes ABC dynamically across ALL in-stock pallets (including pallets pending put-away).
 * - Computes target/reserved slots for ALL in-stock pallets so pending put-away pallets reserve
 *   their slots cleanly and on-rack pallets never collide with them after sync.
 * - Respects optional lockedSlots map (pinned user-chosen slots); unlocked pallets flow around them.
 * - FIFO (Khu A): groups by value group (oldest group first), assigns each group contiguously along
 *   consecutive columns inside a dedicated row in its ABC tier band.
 * - LIFO (Khu B): heaviest first (mandatory heavy below / light above), value group breaks ties.
 * - FEFO (Khu C): earliest expiry first (near-to-far columns), value group keeps same-expiry adjacent.
 */
export function computeZoneTargetLayout(
  pallets: PalletRecord[],
  layout: WarehouseLayout,
  zoneId: WarehouseZoneId,
  lockedSlots?: ReadonlyMap<string, number>
): Map<string, number> {
  const targetMap = new Map<string, number>();
  if (layout.total <= 0) return targetMap;

  const zoneRule = WAREHOUSE_ZONES[zoneId].rule;
  const abcResult = computeAbcClassification(pallets);
  const inStock = pallets.filter((p) => !p.dateOut && !p.staged && p.putAwayVerified !== false);

  const used = new Set<number>();
  const runningPallets: PalletRecord[] = [];
  const unlocked: PalletRecord[] = [];

  for (const p of inStock) {
    const lockedIdx = p.putAwayVerified !== false ? lockedSlots?.get(p.id) : undefined;
    if (
      typeof lockedIdx === 'number' &&
      Number.isInteger(lockedIdx) &&
      lockedIdx >= 0 &&
      lockedIdx < layout.total &&
      !used.has(lockedIdx)
    ) {
      used.add(lockedIdx);
      targetMap.set(p.id, lockedIdx);
      runningPallets.push({ ...p, slotIndex: lockedIdx });
    } else {
      unlocked.push(p);
    }
  }

  if (zoneRule === 'FIFO') {
    const groupMap = new Map<string, PalletRecord[]>();
    for (const p of unlocked) {
      const k = getValueGroupKey(p);
      let list = groupMap.get(k);
      if (!list) {
        list = [];
        groupMap.set(k, list);
      }
      list.push(p);
    }
    const orderedGroups = Array.from(groupMap.entries())
      .map(([key, items]) => ({
        key,
        items: [...items].sort((a, b) => comparePalletsByRule(a, b, 'FIFO')),
      }))
      .sort((a, b) => comparePalletsByRule(a.items[0], b.items[0], 'FIFO'));

    for (const grp of orderedGroups) {
      const lead = grp.items[0];
      const effAbc: AbcClass = abcResult.classMap.get(lead.id) || 'B';
      const effStorage: StorageType = lead.storageType || 'normal';
      const orderedLevels = getOrderedLevelsForAbc(layout.levels, effAbc, effStorage);
      const primaryBandCount = getPrimaryBandLevelCount(layout.levels, effAbc, effStorage);

      let remaining = [...grp.items];
      // If a locked pallet from this same value group is already on rack, place remaining siblings adjacent first
      const existingGroupStats = collectGroupStatsOnRack(
        grp.key,
        layout,
        used,
        runningPallets,
        targetMap
      );
      if (existingGroupStats.length > 0) {
        while (remaining.length > 0) {
          const p = remaining.shift()!;
          const slot = pickSingleSlotInternal(
            layout,
            used,
            p.storageType || 'normal',
            'FIFO',
            abcResult.classMap.get(p.id) || effAbc,
            p.expiry,
            runningPallets,
            targetMap,
            getPalletWeight(p),
            grp.key
          ).slotIndex;
          if (slot !== null) {
            used.add(slot);
            targetMap.set(p.id, slot);
            runningPallets.push({ ...p, slotIndex: slot });
          }
        }
        continue;
      }

      while (remaining.length > 0) {
        const chunkLen = Math.min(remaining.length, layout.perRow);
        const run = findBestRowRunForNewGroup(
          chunkLen,
          layout,
          used,
          orderedLevels,
          primaryBandCount
        );
        if (run && run.length > 0) {
          const take = Math.min(run.length, remaining.length);
          for (let i = 0; i < take; i++) {
            const p = remaining[i];
            const slot = run[i];
            used.add(slot);
            targetMap.set(p.id, slot);
            runningPallets.push({ ...p, slotIndex: slot });
          }
          remaining = remaining.slice(take);
        } else {
          const p = remaining.shift()!;
          const slot = pickSingleSlotInternal(
            layout,
            used,
            p.storageType || 'normal',
            'FIFO',
            abcResult.classMap.get(p.id) || effAbc,
            p.expiry,
            runningPallets,
            targetMap,
            getPalletWeight(p),
            grp.key
          ).slotIndex;
          if (slot !== null) {
            used.add(slot);
            targetMap.set(p.id, slot);
            runningPallets.push({ ...p, slotIndex: slot });
          }
        }
      }
    }
  } else if (zoneRule === 'LIFO') {
    const sorted = [...unlocked].sort((a, b) => {
      const wDiff = getPalletWeight(b) - getPalletWeight(a);
      if (Math.abs(wDiff) > 1e-6) return wDiff;
      const gDiff = getValueGroupKey(a).localeCompare(getValueGroupKey(b));
      if (gDiff !== 0) return gDiff;
      return comparePalletsByRule(a, b, 'FIFO');
    });
    for (const p of sorted) {
      const slot = pickSingleSlotInternal(
        layout,
        used,
        'normal',
        'LIFO',
        abcResult.classMap.get(p.id) || 'B',
        p.expiry,
        runningPallets,
        targetMap,
        getPalletWeight(p),
        getValueGroupKey(p)
      ).slotIndex;
      if (slot !== null) {
        used.add(slot);
        targetMap.set(p.id, slot);
        runningPallets.push({ ...p, slotIndex: slot });
      }
    }
  } else {
    // FEFO (Khu C): expiry ascending (mandatory), then value group, then arrival order
    const sorted = [...unlocked].sort((a, b) => {
      const expA = a.expiry || '9999-12-31';
      const expB = b.expiry || '9999-12-31';
      if (expA !== expB) return expA.localeCompare(expB);
      const gDiff = getValueGroupKey(a).localeCompare(getValueGroupKey(b));
      if (gDiff !== 0) return gDiff;
      return comparePalletsByRule(a, b, 'FIFO');
    });
    for (const p of sorted) {
      const effAbc: AbcClass = abcResult.classMap.get(p.id) || 'B';
      const effStorage: StorageType = p.storageType || (zoneId === 'cold' ? 'cold' : 'normal');
      const slot = pickSingleSlotInternal(
        layout,
        used,
        effStorage,
        'FEFO',
        effAbc,
        p.expiry,
        runningPallets,
        targetMap,
        getPalletWeight(p),
        getValueGroupKey(p)
      ).slotIndex;
      if (slot !== null) {
        used.add(slot);
        targetMap.set(p.id, slot);
        runningPallets.push({ ...p, slotIndex: slot });
      }
    }
  }

  return targetMap;
}

/**
 * Compatibility wrapper around computeZoneTargetLayout for suggesting a single pallet's slot.
 */
export function suggestPutAwaySlotWithWarning(
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  storageType: StorageType = 'normal',
  zoneRule: WarehouseRule = 'FIFO',
  _abcClass: AbcClass = 'B',
  expiryDate?: string,
  existingPallets?: PalletRecord[],
  _slotAssignments?: Map<string, number>,
  palletWeight?: number,
  valueGroupKey?: string
): PutAwaySuggestion {
  if (layout.total <= 0) return { slotIndex: null, warning: null };
  const zoneId: WarehouseZoneId =
    zoneRule === 'LIFO' ? 'material' : zoneRule === 'FEFO' ? 'cold' : 'normal';
  const [rawSkuOrName, rawPrice] = (valueGroupKey || '').split('|');
  const probeId = '__putaway_probe__';
  const existing = (existingPallets || []).filter((p) => !p.dateOut && !p.staged);
  const maxCreated = existing.reduce(
    (mx, p) => (typeof p.createdAtMs === 'number' && p.createdAtMs > mx ? p.createdAtMs : mx),
    0
  );
  const probe: PalletRecord = {
    id: probeId,
    code: probeId,
    name: rawSkuOrName || 'PROBE',
    skuCode: rawSkuOrName || undefined,
    dateIn: todayISO(),
    dateOut: '',
    qty: 1,
    unit: 'thùng',
    price: Number(rawPrice) || 0,
    unitWeight: typeof palletWeight === 'number' && Number.isFinite(palletWeight) ? palletWeight : 0,
    expiry: expiryDate || '',
    note: '',
    receiverName: '',
    delivererName: '',
    truckPlate: '',
    company: '',
    storageType,
    putAwayVerified: true,
    createdAtMs: Math.max(Date.now(), maxCreated + 1),
  };

  // Honor any synthetic blockers present in usedSlots that don't correspond to existing pallets
  const locked = new Map<string, number>();
  const blockers: PalletRecord[] = [];
  if (existing.length === 0 && usedSlots.size > 0) {
    let idx = 0;
    usedSlots.forEach((sIdx) => {
      const bId = `__blocker_${idx++}`;
      blockers.push({ ...probe, id: bId, code: bId, name: bId, skuCode: undefined });
      locked.set(bId, sIdx);
    });
  }

  const targetMap = computeZoneTargetLayout(
    [...existing, ...blockers, probe],
    layout,
    zoneId,
    locked.size > 0 ? locked : undefined
  );
  return { slotIndex: targetMap.get(probeId) ?? null, warning: null };
}

/**
 * Step 5 Put-away Algorithm wrapper delegating to computeZoneTargetLayout.
 */
export function suggestPutAwaySlot(
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  storageType: StorageType = 'normal',
  zoneRule: WarehouseRule = 'FIFO',
  abcClass: AbcClass = 'B',
  expiryDate?: string,
  existingPallets?: PalletRecord[],
  slotAssignments?: Map<string, number>,
  palletWeight?: number,
  valueGroupKey?: string
): number | null {
  return suggestPutAwaySlotWithWarning(
    layout,
    usedSlots,
    storageType,
    zoneRule,
    abcClass,
    expiryDate,
    existingPallets,
    slotAssignments,
    palletWeight,
    valueGroupKey
  ).slotIndex;
}

/**
 * Suggests a guaranteed-empty slot for a specific pending put-away pallet using the unified
 * computeZoneTargetLayout rules. If the pallet's reserved target slot is currently occupied
 * (e.g. by a locked or unsynced pallet), picks the next best empty slot in zone priority order.
 */
export function suggestEmptyPutAwaySlotForPallet(
  pallets: PalletRecord[],
  palletId: string,
  layout: WarehouseLayout,
  zoneId: WarehouseZoneId,
  occupiedSlots?: ReadonlySet<number>
): number | null {
  if (layout.total <= 0) return null;
  const targetPallet = pallets.find((p) => p.id === palletId && !p.dateOut && !p.staged);
  if (!targetPallet) return null;

  const occupied = occupiedSlots
    ? new Set<number>(occupiedSlots)
    : (() => {
        const assigns = resolveSlotAssignments(pallets, layout.total);
        const set = new Set<number>();
        assigns.forEach((sIdx, pid) => {
          if (pid !== palletId) set.add(sIdx);
        });
        return set;
      })();

  const locked = new Map<string, number>();
  for (const p of pallets) {
    if (p.id === palletId || p.dateOut || p.staged || p.putAwayVerified === false) continue;
    if (
      p.slotLocked &&
      typeof p.slotIndex === 'number' &&
      Number.isInteger(p.slotIndex) &&
      p.slotIndex >= 0 &&
      p.slotIndex < layout.total
    ) {
      locked.set(p.id, p.slotIndex);
    }
  }

  const evalPallets =
    targetPallet.putAwayVerified === false
      ? pallets.map((p) => (p.id === palletId ? { ...p, putAwayVerified: true } : p))
      : pallets;

  const targetMap = computeZoneTargetLayout(
    evalPallets,
    layout,
    zoneId,
    locked.size > 0 ? locked : undefined
  );
  const reserved = targetMap.get(palletId);
  if (typeof reserved === 'number' && !occupied.has(reserved)) {
    return reserved;
  }

  const abcResult = computeAbcClassification(evalPallets);
  const effAbc: AbcClass = abcResult.classMap.get(palletId) || 'B';
  const zoneRule = WAREHOUSE_ZONES[zoneId].rule;
  const effStorage: StorageType =
    zoneRule === 'LIFO'
      ? 'normal'
      : targetPallet.storageType || (zoneId === 'cold' ? 'cold' : 'normal');

  const onRack = pallets.filter(
    (p) => !p.dateOut && !p.staged && p.id !== palletId && p.putAwayVerified !== false
  );
  const onRackAssigns = resolveSlotAssignments(onRack, layout.total);
  const picked = pickSingleSlotInternal(
    layout,
    occupied,
    effStorage,
    zoneRule,
    effAbc,
    targetPallet.expiry,
    onRack,
    onRackAssigns,
    getPalletWeight(targetPallet),
    getValueGroupKey(targetPallet)
  ).slotIndex;

  if (typeof picked === 'number' && !occupied.has(picked)) {
    return picked;
  }

  const candidates = buildOrderedSlotCandidates(layout, effStorage, zoneRule, effAbc);
  for (const idx of candidates) {
    if (!occupied.has(idx)) return idx;
  }
  return null;
}

/**
 * Full 3D Auto-Slotting Engine delegating directly to computeZoneTargetLayout.
 */
export function arrangeWarehouseSlots(
  pallets: PalletRecord[],
  layout: WarehouseLayout,
  zoneId: WarehouseZoneId,
  lockedSlots?: ReadonlyMap<string, number>
): PalletRecord[] {
  if (layout.total <= 0) return pallets;
  const abcResult = computeAbcClassification(pallets);
  const targetMap = computeZoneTargetLayout(pallets, layout, zoneId, lockedSlots);

  return pallets.map((p) => {
    if (p.dateOut || p.staged) return p;
    const assignedAbc = abcResult.classMap.get(p.id);
    if (p.putAwayVerified === false) {
      return { ...p, abcClass: assignedAbc };
    }
    const assignedSlot = targetMap.get(p.id);
    return {
      ...p,
      abcClass: assignedAbc,
      slotIndex: typeof assignedSlot === 'number' ? assignedSlot : p.slotIndex,
    };
  });
}

/**
 * Batch put-away assignment powered solely by computeZoneTargetLayout.
 * Computes ABC once across existing + incoming pallets and assigns slots only to on-rack incoming pallets.
 */
export function assignBatchPutAwaySlots(
  existingPallets: PalletRecord[],
  incomingPallets: PalletRecord[],
  layout: WarehouseLayout,
  zoneId: WarehouseZoneId,
  existingSlotMap?: Map<string, number>
): { pallets: PalletRecord[]; warning: string | null } {
  const maxCreatedAtMs = existingPallets.reduce(
    (mx, p) => (typeof p.createdAtMs === 'number' && p.createdAtMs > mx ? p.createdAtMs : mx),
    0
  );

  const prepared = incomingPallets.map((np, idx) => ({
    ...np,
    createdAtMs:
      typeof np.createdAtMs === 'number'
        ? np.createdAtMs
        : Math.max(Date.now(), maxCreatedAtMs + 1) + idx,
  }));

  const combined = [...existingPallets, ...prepared];
  const batchAbc = computeAbcClassification(combined);

  // Preserve any explicitly locked existing slots and explicit incoming slots
  const locked = new Map<string, number>();
  for (const p of existingPallets) {
    if (p.dateOut || p.staged || p.putAwayVerified === false || !p.slotLocked) continue;
    const sIdx = existingSlotMap ? existingSlotMap.get(p.id) : p.slotIndex;
    if (typeof sIdx === 'number' && sIdx >= 0 && sIdx < layout.total) {
      locked.set(p.id, sIdx);
    }
  }
  for (const np of prepared) {
    if (palletStatus(np).out || np.staged || np.putAwayVerified === false) continue;
    if (typeof np.slotIndex === 'number' && np.slotIndex >= 0 && np.slotIndex < layout.total) {
      locked.set(np.id, np.slotIndex);
    }
  }

  const targetMap = computeZoneTargetLayout(
    combined,
    layout,
    zoneId,
    locked.size > 0 ? locked : undefined
  );

  const assigned = prepared.map((np) => {
    if (palletStatus(np).out || np.staged) return np;
    const assignedAbc = batchAbc.classMap.get(np.id);
    if (np.putAwayVerified === false) {
      return {
        ...np,
        abcClass: assignedAbc,
      };
    }
    const assignedSlot = targetMap.get(np.id);
    return {
      ...np,
      abcClass: assignedAbc,
      slotIndex: typeof assignedSlot === 'number' ? assignedSlot : np.slotIndex,
    };
  });

  return { pallets: assigned, warning: null };
}

/**
 * Step 8 FEFO / FIFO / LIFO Outbound Allocation Algorithm:
 * Selects only Available (non-quarantine, non-expired/locked) in-stock pallets.
 */
export function suggestFefoFifoAllocation(
  pallets: PalletRecord[],
  strategy: 'FEFO' | 'FIFO' | 'LIFO',
  searchText = ''
): PalletRecord[] {
  const q = searchText.trim().toLowerCase();
  const eligible = pallets.filter((p) => {
    const st = palletStatus(p);
    if (st.out || p.staged || st.effectiveQc !== 'available') return false;
    if (q) {
      return (
        p.name.toLowerCase().includes(q) ||
        (p.lotNumber || '').toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return eligible.sort((a, b) => comparePalletsByRule(a, b, strategy));
}

/**
 * Keeps FIFO/LIFO/FEFO ordering across distinct lots/pallets intact, while reversing child pallets
 * sharing the same parentBatch so later-created children (e.g. PL-006-2 before PL-006-1) are picked first.
 */
export function reorderOutboundPickPriority(ordered: PalletRecord[]): PalletRecord[] {
  if (ordered.length <= 1) return ordered;
  const result = [...ordered];
  const groupIndices = new Map<string, number[]>();

  ordered.forEach((p, idx) => {
    const parent = p.parentBatch?.trim();
    if (!parent) return;
    const list = groupIndices.get(parent);
    if (list) list.push(idx);
    else groupIndices.set(parent, [idx]);
  });

  const parseChildSuffix = (code: string, parent: string): number => {
    const prefix = `${parent}-`;
    if (code.startsWith(prefix)) {
      const n = parseInt(code.slice(prefix.length), 10);
      if (Number.isFinite(n)) return n;
    }
    const m = code.match(/-(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
    return 0;
  };

  groupIndices.forEach((indices, parent) => {
    if (indices.length <= 1) return;
    const sorted = indices
      .map((idx) => ordered[idx])
      .sort((a, b) => {
        const diffChrono = getPalletChronoOrder(b) - getPalletChronoOrder(a);
        if (diffChrono !== 0) return diffChrono;
        return parseChildSuffix(b.code, parent) - parseChildSuffix(a.code, parent);
      });
    indices.forEach((slotPos, k) => {
      result[slotPos] = sorted[k];
    });
  });

  return result;
}

export function resolveSlotAssignments(
  pallets: PalletRecord[],
  capacity: number
): Map<string, number> {
  const map = new Map<string, number>();
  if (capacity <= 0) return map;

  const used = new Set<number>();
  const inStock = pallets.filter((p) => !p.dateOut && !p.staged && p.putAwayVerified !== false);

  for (const p of inStock) {
    if (
      typeof p.slotIndex === 'number' &&
      Number.isInteger(p.slotIndex) &&
      p.slotIndex >= 0 &&
      p.slotIndex < capacity &&
      !used.has(p.slotIndex)
    ) {
      used.add(p.slotIndex);
      map.set(p.id, p.slotIndex);
    }
  }

  let cursor = 0;
  for (const p of inStock) {
    if (map.has(p.id)) continue;
    while (used.has(cursor) && cursor < capacity) cursor++;
    if (cursor < capacity) {
      used.add(cursor);
      map.set(p.id, cursor);
    }
  }

  return map;
}

export async function fileToDataURLCompressed(
  file: File,
  maxDim = 1200
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const result = String(reader.result || '');
      if (!file.type.startsWith('image/')) {
        resolve(result);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        if (scale >= 1 && result.length < 180_000) {
          resolve(result);
          return;
        }
        const cvs = document.createElement('canvas');
        cvs.width = Math.round(img.width * scale);
        cvs.height = Math.round(img.height * scale);
        const ctx = cvs.getContext('2d');
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.drawImage(img, 0, 0, cvs.width, cvs.height);
        resolve(cvs.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = () => resolve(result);
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}

export const DEFAULT_PARAMS: WarehouseParams = {
  orientation: 'width',
  L: 36,
  W: 22,
  H: 8,
  plL: 1.2,
  plW: 1.0,
  plH: 1.4,
  aisle: 3.0,
  lvlGap: 0.2,
  topGap: 0.5,
  wallGap: 0.5,
  wgtPerPallet: 500,
  volPerPallet: 1.8,
};

export const MATERIAL_ZONE_PARAMS: WarehouseParams = {
  orientation: 'width',
  L: 40.5,
  W: 34,
  H: 8.5,
  plL: 1.2,
  plW: 1.1,
  plH: 1.6,
  aisle: 3.0,
  lvlGap: 0.3,
  topGap: 0.7,
  wallGap: 0.5,
  wgtPerPallet: 500,
  volPerPallet: 1.8,
};

export const DEFAULT_PARAMS_BY_ZONE: Record<WarehouseZoneId, WarehouseParams> = {
  normal: { ...DEFAULT_PARAMS },
  material: { ...MATERIAL_ZONE_PARAMS },
  cold: { ...DEFAULT_PARAMS },
};

export function createInitialPalletsForZone(zoneId: WarehouseZoneId): PalletRecord[] {
  const today = todayISO();
  const baseSeedMs = Date.now() - 86_400_000;
  if (zoneId === 'material') {
    const d0 = today;
    const d1 = shiftDaysISO(today, -1);
    const d4 = shiftDaysISO(today, -4);
    const d13 = shiftDaysISO(today, -13);
    const d14 = shiftDaysISO(today, -14);
    const d19 = shiftDaysISO(today, -19);
    const d20 = shiftDaysISO(today, -20);
    return [
      {
        id: 'mat_p1',
        code: 'PL-0001',
        category: 'NL',
        productGroup: 'PVC',
        lpnCode: 'LPN-VL-0001',
        lotNumber: generateStandardLotCode('PVC', d0, 1),
        supplierLot: 'SP-PVC-01',
        mfgDate: d0,
        name: 'Hạt nhựa nguyên sinh PVC',
        dateIn: d0,
        dateOut: '',
        qty: 40,
        unit: 'bao',
        price: 680000,
        unitWeight: 25,
        expiry: shiftDaysISO(today, 1095),
        note: 'Lô SX mới nhất - Xếp phía trên/phía trước theo LIFO (Nhóm A)',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51F-554.56',
        company: 'AZ Logistics',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-091',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 40,
        slotIndex: 696,
        movementHistory: [
          {
            id: 'm_mat_1',
            time: `${d0} 08:20`,
            action: 'PUT_AWAY',
            fromLoc: 'Bãi xe nhập / xuất',
            toLoc: 'B-01-01-04',
            actor: 'Nguyễn Văn Hùng (Xe nâng)',
            note: 'Cất lô PVC ưu tiên phía trên/phía trước theo LIFO',
          },
        ],
      },
      {
        id: 'mat_p2',
        code: 'PL-0002',
        category: 'NL',
        productGroup: 'PVC',
        lpnCode: 'LPN-VL-0002',
        lotNumber: generateStandardLotCode('PVC', d14, 2),
        supplierLot: 'SP-PVC-00',
        mfgDate: d14,
        name: 'Hạt nhựa nguyên sinh PVC (Lô cũ)',
        dateIn: d13,
        dateOut: '',
        qty: 32,
        unit: 'bao',
        price: 620000,
        unitWeight: 25,
        expiry: shiftDaysISO(today, 1080),
        note: 'Lô nhập trước - Đẩy lùi về sau/tầng dưới theo nguyên tắc LIFO',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51F-554.56',
        company: 'AZ Logistics',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-085',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 20,
        slotIndex: 12,
        movementHistory: [],
      },
      {
        id: 'mat_p3',
        code: 'PL-0003',
        category: 'NL',
        productGroup: 'TC',
        lpnCode: 'LPN-VL-0003',
        lotNumber: generateStandardLotCode('TC', d1, 1),
        supplierLot: 'HP-STEEL-14',
        mfgDate: d1,
        name: 'Thép cuộn cán nguội Hòa Phát',
        dateIn: d1,
        dateOut: '',
        qty: 12,
        unit: 'cuộn',
        price: 3850000,
        unitWeight: 180,
        expiry: shiftDaysISO(today, 1460),
        note: 'Nhóm A giá trị cao - Gần cửa xuất/nhập',
        receiverName: 'Trần Văn Hùng',
        delivererName: 'Phạm Quốc Bảo',
        truckPlate: '51C-882.10',
        company: 'Vận tải Miền Nam',
        qcStatus: 'available',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-090',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 30,
        slotIndex: 465,
        movementHistory: [],
      },
      {
        id: 'mat_p4',
        code: 'PL-0004',
        category: 'NL',
        productGroup: 'XM',
        lpnCode: 'LPN-VL-0004',
        lotNumber: generateStandardLotCode('XM', d20, 1),
        supplierLot: 'HT-CEM-25',
        mfgDate: d20,
        name: 'Xi măng PCB40 Hà Tiên',
        dateIn: d19,
        dateOut: '',
        qty: 40,
        unit: 'bao',
        price: 92000,
        unitWeight: 50,
        expiry: shiftDaysISO(today, 160),
        note: 'Nhóm C - Bố trí khu vực sau/tầng thấp hơn hàng mới',
        receiverName: 'Trần Văn Hùng',
        delivererName: 'Đỗ Hoàng Nam',
        truckPlate: '60C-319.44',
        company: 'Tân Cảng Express',
        qcStatus: 'available',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-082',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 10,
        slotIndex: 22,
        movementHistory: [],
      },
      {
        id: 'mat_p5',
        code: 'PL-0005',
        category: 'NL',
        productGroup: 'GM',
        lpnCode: 'LPN-VL-0005',
        lotNumber: generateStandardLotCode('GM', d4, 1),
        supplierLot: 'VIG-10',
        mfgDate: d4,
        name: 'Gạch men ốp lát 60x60 Viglacera',
        dateIn: d4,
        dateOut: '',
        qty: 50,
        unit: 'thùng',
        price: 195000,
        unitWeight: 22,
        expiry: shiftDaysISO(today, 1825),
        note: 'Nhóm B biệt trữ kiểm định',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Phạm Quốc Bảo',
        truckPlate: '51C-882.10',
        company: 'Vận tải Miền Nam',
        qcStatus: 'quarantine',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'fragile',
        asnCode: 'ASN-VL-088',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 25,
        slotIndex: 14,
        movementHistory: [],
      },
    ];
  }

  if (zoneId === 'cold') {
    const d2 = shiftDaysISO(today, -2);
    const d7 = shiftDaysISO(today, -7);
    const d10 = shiftDaysISO(today, -10);
    const d14 = shiftDaysISO(today, -14);
    const d17 = shiftDaysISO(today, -17);
    return [
      {
        id: 'cold_p1',
        code: 'PL-0001',
        category: 'TP',
        productGroup: 'TX',
        lpnCode: 'LPN-KL-0001',
        lotNumber: generateStandardLotCode('TX', shiftDaysISO(today, -180), 1),
        supplierLot: 'THP-09',
        mfgDate: shiftDaysISO(today, -180),
        name: 'Sữa chua uống Probi 65ml',
        dateIn: d14,
        dateOut: '',
        qty: 80,
        unit: 'thùng',
        price: 220000,
        unitWeight: 6.5,
        expiry: shiftDaysISO(today, 28),
        note: 'Hạn SD ngắn nhất - Xếp sát cửa xuất FEFO (Nhóm A)',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Đỗ Hoàng Nam',
        truckPlate: '60C-319.44',
        company: 'ColdChain VN',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-083',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 10,
        slotIndex: 0,
        movementHistory: [],
      },
      {
        id: 'cold_p2',
        code: 'PL-0002',
        category: 'TP',
        productGroup: 'DL',
        lpnCode: 'LPN-KL-0002',
        lotNumber: generateStandardLotCode('DL', shiftDaysISO(today, -60), 1),
        supplierLot: 'DL-VN-882',
        mfgDate: shiftDaysISO(today, -60),
        name: 'Sữa tươi thanh trùng Dutch Lady 1L',
        dateIn: d10,
        dateOut: '',
        qty: 60,
        unit: 'thùng',
        price: 390000,
        unitWeight: 12,
        expiry: shiftDaysISO(today, 120),
        note: 'Nhóm A giá trị cao - Đạt chuẩn lạnh',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51F-554.56',
        company: 'ColdChain VN',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-085',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 20,
        slotIndex: 1,
        movementHistory: [],
      },
      {
        id: 'cold_p3',
        code: 'PL-0003',
        category: 'TP',
        productGroup: 'CH',
        lpnCode: 'LPN-KL-0003',
        lotNumber: generateStandardLotCode('CH', shiftDaysISO(today, -3), 1),
        supplierLot: 'SAL-NW-12',
        mfgDate: shiftDaysISO(today, -3),
        name: 'Cá hồi Phi lê Na Uy (-18°C)',
        dateIn: d2,
        dateOut: '',
        qty: 45,
        unit: 'thùng',
        price: 1650000,
        unitWeight: 10,
        expiry: shiftDaysISO(today, 280),
        note: 'Hạn dài - Xếp lùi về sau theo FEFO',
        receiverName: 'Trần Văn Hùng',
        delivererName: 'Phạm Quốc Bảo',
        truckPlate: '51D-774.21',
        company: 'SeaCold Express',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-089',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 40,
        slotIndex: 10,
        movementHistory: [],
      },
      {
        id: 'cold_p4',
        code: 'PL-0004',
        category: 'TP',
        productGroup: 'BA',
        lpnCode: 'LPN-KL-0004',
        lotNumber: generateStandardLotCode('BA', shiftDaysISO(today, -27), 1),
        supplierLot: 'ANC-1118',
        mfgDate: shiftDaysISO(today, -27),
        name: 'Bơ lạt Anchor New Zealand 5kg',
        dateIn: d7,
        dateOut: '',
        qty: 30,
        unit: 'thùng',
        price: 410000,
        unitWeight: 5,
        expiry: shiftDaysISO(today, 195),
        note: 'Nhóm B vùng trung gian',
        receiverName: 'Trần Văn Hùng',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51D-774.21',
        company: 'SeaCold Express',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-087',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 30,
        slotIndex: 11,
        movementHistory: [],
      },
      {
        id: 'cold_p5',
        code: 'PL-0005',
        category: 'TP',
        productGroup: 'KC',
        lpnCode: 'LPN-KL-0005',
        lotNumber: generateStandardLotCode('KC', shiftDaysISO(today, -43), 1),
        supplierLot: 'KCN-02',
        mfgDate: shiftDaysISO(today, -43),
        name: 'Kem viên Vani hộp nhỏ',
        dateIn: d17,
        dateOut: '',
        qty: 20,
        unit: 'thùng',
        price: 110000,
        unitWeight: 4,
        expiry: shiftDaysISO(today, 150),
        note: 'Nhóm C giá trị thấp - Biệt trữ kiểm tra nhiệt độ',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Đỗ Hoàng Nam',
        truckPlate: '60C-319.44',
        company: 'ColdChain VN',
        qcStatus: 'quarantine',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-080',
        putAwayVerified: true,
        createdAtMs: baseSeedMs + 5,
        slotIndex: 20,
        movementHistory: [],
      },
    ];
  }

  // Default: 'normal' (Khu A - FIFO)
  const d14 = shiftDaysISO(today, -14);
  const d9 = shiftDaysISO(today, -9);
  const d6 = shiftDaysISO(today, -6);
  const d2 = shiftDaysISO(today, -2);
  const d1 = shiftDaysISO(today, -1);
  return [
    {
      id: 'p1',
      code: 'PL-0001',
      category: 'GD',
      productGroup: 'HH',
      lpnCode: 'LPN-2612-0001',
      lotNumber: generateStandardLotCode('HH', shiftDaysISO(today, -25), 1),
      supplierLot: 'ACE-2611',
      mfgDate: shiftDaysISO(today, -25),
      name: 'Mì gói Hảo Hảo Tôm Chua Cay',
      dateIn: d14,
      dateOut: '',
      qty: 120,
      unit: 'thùng',
      price: 118000,
      unitWeight: 3.2,
      expiry: shiftDaysISO(today, 155),
      note: 'Nhập trước nhất (FIFO) - Xuất trước tiên (Nhóm A gần cửa)',
      receiverName: 'Nguyễn Minh Tuấn',
      delivererName: 'Lê Anh Thư',
      truckPlate: '51F-554.56',
      company: 'AZ Logistics',
      qcStatus: 'available',
      qcInspector: 'Trần Thị Mai (QC)',
      storageType: 'fragile',
      asnCode: 'ASN-2026-081',
      putAwayVerified: true,
      createdAtMs: baseSeedMs + 10,
      slotIndex: 0,
      movementHistory: [
        {
          id: 'm1',
          time: `${d14} 08:15`,
          action: 'QC_PASSED',
          fromLoc: 'Bãi xe nhập / xuất',
          toLoc: 'Kiểm định QC',
          actor: 'Trần Thị Mai (QC)',
          note: 'Đạt kiểm định mẫu, cấp mã lô chuẩn',
        },
        {
          id: 'm2',
          time: `${d14} 08:32`,
          action: 'PUT_AWAY',
          fromLoc: 'Bãi xe nhập / xuất',
          toLoc: 'A-01-01-01',
          actor: 'Nguyễn Văn Hùng (Xe nâng)',
          note: 'Xếp FIFO tầng dưới gần cửa kho',
        },
      ],
    },
    {
      id: 'p2',
      code: 'PL-0002',
      category: 'GD',
      productGroup: 'DN',
      lpnCode: 'LPN-2612-0002',
      lotNumber: generateStandardLotCode('DN', shiftDaysISO(today, -10), 1),
      supplierLot: 'NEP-901',
      mfgDate: shiftDaysISO(today, -10),
      name: 'Dầu ăn Neptune Light 2L',
      dateIn: d9,
      dateOut: '',
      qty: 75,
      unit: 'thùng',
      price: 495000,
      unitWeight: 12,
      expiry: shiftDaysISO(today, 540),
      note: 'Nhóm A doanh thu cao - Gần cửa kho',
      receiverName: 'Nguyễn Minh Tuấn',
      delivererName: 'Lê Anh Thư',
      truckPlate: '51F-554.56',
      company: 'AZ Logistics',
      qcStatus: 'available',
      qcInspector: 'Trần Thị Mai (QC)',
      storageType: 'normal',
      asnCode: 'ASN-2026-082',
      putAwayVerified: true,
      createdAtMs: baseSeedMs + 20,
      slotIndex: 1,
      movementHistory: [],
    },
    {
      id: 'p3',
      code: 'PL-0003',
      category: 'GD',
      productGroup: 'NM',
      lpnCode: 'LPN-2612-0003',
      lotNumber: generateStandardLotCode('NM', shiftDaysISO(today, -7), 1),
      supplierLot: 'MSN-1208',
      mfgDate: shiftDaysISO(today, -7),
      name: 'Nước mắm Nam Ngư Đệ Nhị',
      dateIn: d6,
      dateOut: '',
      qty: 50,
      unit: 'thùng',
      price: 215000,
      unitWeight: 9.5,
      expiry: shiftDaysISO(today, 420),
      note: 'Nhóm B - Khu vực trung gian',
      receiverName: 'Trần Văn Hùng',
      delivererName: 'Phạm Quốc Bảo',
      truckPlate: '51C-882.10',
      company: 'Vận tải Miền Nam',
      qcStatus: 'available',
      qcInspector: 'Lê Minh Khôi (QC)',
      storageType: 'normal',
      asnCode: 'ASN-2026-083',
      putAwayVerified: true,
      createdAtMs: baseSeedMs + 30,
      slotIndex: 10,
      movementHistory: [],
    },
    {
      id: 'p4',
      code: 'PL-0004',
      category: 'GD',
      productGroup: 'PP',
      lpnCode: 'LPN-2612-0004',
      lotNumber: generateStandardLotCode('PP', shiftDaysISO(today, -3), 1),
      supplierLot: 'PUL-12',
      mfgDate: shiftDaysISO(today, -3),
      name: 'Khăn giấy hộp Pulppy Classic',
      dateIn: d2,
      dateOut: '',
      qty: 35,
      unit: 'thùng',
      price: 98000,
      unitWeight: 4.5,
      expiry: shiftDaysISO(today, 1095),
      note: 'Nhóm C - Xếp khu vực sau / tầng cao',
      receiverName: 'Trần Văn Hùng',
      delivererName: 'Phạm Quốc Bảo',
      truckPlate: '51C-882.10',
      company: 'Vận tải Miền Nam',
      qcStatus: 'available',
      qcInspector: 'Lê Minh Khôi (QC)',
      storageType: 'normal',
      asnCode: 'ASN-2026-084',
      putAwayVerified: true,
      createdAtMs: baseSeedMs + 40,
      slotIndex: 22,
      movementHistory: [],
    },
    {
      id: 'p5',
      code: 'PL-0005',
      category: 'GD',
      productGroup: 'DB',
      lpnCode: 'LPN-2612-0005',
      lotNumber: generateStandardLotCode('DB', d1, 1),
      supplierLot: 'BHS-14',
      mfgDate: d1,
      name: 'Đường tinh luyện Biên Hòa 1kg',
      dateIn: d1,
      dateOut: '',
      qty: 28,
      unit: 'bao',
      price: 112000,
      unitWeight: 20,
      expiry: shiftDaysISO(today, 365),
      note: 'Tách biệt trữ kiểm tra độ ẩm bao bì',
      receiverName: 'Nguyễn Minh Tuấn',
      delivererName: 'Đỗ Hoàng Nam',
      truckPlate: '60C-319.44',
      company: 'Tân Cảng Express',
      qcStatus: 'quarantine',
      qcInspector: 'Lê Minh Khôi (QC)',
      storageType: 'normal',
      asnCode: 'ASN-2026-085',
      putAwayVerified: true,
      createdAtMs: baseSeedMs + 50,
      slotIndex: 23,
      movementHistory: [],
    },
  ];
}

export function createInitialPallets(): PalletRecord[] {
  return createInitialPalletsForZone('normal');
}

export function createInitialAsnsForZone(zoneId: WarehouseZoneId): AsnRecord[] {
  const today = todayISO();
  if (zoneId === 'material') {
    return [
      {
        id: 'asn_mat_1',
        asnCode: 'ASN-VL-095',
        poCode: 'PO-VL-5501',
        category: 'NL',
        supplier: 'Nhựa Bình Minh',
        productGroup: 'PVC',
        itemName: 'Hạt nhựa nguyên sinh PVC',
        expectedQty: 80,
        palletCount: 2,
        unit: 'bao',
        unitWeight: 25,
        unitVolume: 0.04,
        price: 680000,
        dock: 'Dock 02',
        eta: `${today}T15:00`,
        storageType: 'normal',
        truckPlate: '51C-992.18',
        sealCode: 'SL-VL-2612',
        stage: 'scheduled',
        outerCondition: 'ok',
        anomalyNote: '',
        anomalyPhotos: [],
        qcInspector: '',
        lotNumber: generateStandardLotCode('PVC', today, 2),
        supplierLot: 'BM-PVC-26',
        mfgDate: today,
        expiryDate: '2029-12-15',
        passedQty: 80,
        failedQty: 0,
        lpnList: [],
        scannedLpns: [],
        varianceConfirmed: false,
        createdPalletIds: [],
        putAwayDoneIds: [],
      },
    ];
  }
  if (zoneId === 'cold') {
    return [
      {
        id: 'asn_cold_1',
        asnCode: 'ASN-KL-092',
        poCode: 'PO-KL-4412',
        category: 'TP',
        supplier: 'Công ty CP Sữa Vinamilk',
        productGroup: 'PB',
        itemName: 'Sữa chua uống Probi 65ml',
        expectedQty: 120,
        palletCount: 2,
        unit: 'thùng',
        unitWeight: 6.5,
        unitVolume: 0.03,
        price: 220000,
        dock: 'Dock Lạnh 01',
        eta: `${today}T14:00`,
        storageType: 'cold',
        truckPlate: '51D-774.21',
        sealCode: 'SL-KL-991',
        stage: 'scheduled',
        outerCondition: 'ok',
        anomalyNote: '',
        anomalyPhotos: [],
        qcInspector: '',
        lotNumber: generateStandardLotCode('PB', today, 1),
        supplierLot: 'VNM-PRO-12',
        mfgDate: today,
        expiryDate: '2027-06-30',
        passedQty: 120,
        failedQty: 0,
        lpnList: [],
        scannedLpns: [],
        varianceConfirmed: false,
        createdPalletIds: [],
        putAwayDoneIds: [],
      },
    ];
  }
  return [
    {
      id: 'asn_demo_1',
      asnCode: 'ASN-2026-090',
      poCode: 'PO-2026-4412',
      category: 'GD',
      supplier: 'Acecook Việt Nam',
      productGroup: 'HH',
      itemName: 'Mì gói Hảo Hảo Tôm Chua Cay',
      expectedQty: 120,
      palletCount: 2,
      unit: 'thùng',
      unitWeight: 3.2,
      unitVolume: 0.025,
      price: 118000,
      dock: 'Dock 01',
      eta: `${today}T14:00`,
      storageType: 'normal',
      truckPlate: '51D-774.21',
      sealCode: 'SL-2026-991',
      stage: 'scheduled',
      outerCondition: 'ok',
      anomalyNote: '',
      anomalyPhotos: [],
      qcInspector: '',
      lotNumber: generateStandardLotCode('HH', today, 1),
      supplierLot: 'ACE-2612',
      mfgDate: today,
      expiryDate: '2027-06-30',
      passedQty: 120,
      failedQty: 0,
      lpnList: [],
      scannedLpns: [],
      varianceConfirmed: false,
      createdPalletIds: [],
      putAwayDoneIds: [],
    },
  ];
}

export function createInitialAsns(): AsnRecord[] {
  return createInitialAsnsForZone('normal');
}

export function createInitialCycleCountsForZone(zoneId: WarehouseZoneId): CycleCountTask[] {
  const today = todayISO();
  if (zoneId === 'material') {
    return [
      {
        id: 'cc_mat_1',
        createdAt: `${today} 09:00`,
        palletId: 'mat_p1',
        palletCode: 'PL-0001',
        lpnCode: 'LPN-VL-0001',
        lotNumber: 'PVC-261215-001',
        itemName: 'Hạt nhựa nguyên sinh PVC',
        locationCode: 'B-01-01-01',
        bookQty: 40,
        countedQty: null,
        status: 'pending',
        auditor: '',
        note: 'Kiểm kê luân phiên nhóm A theo ABC (đếm mù)',
        countMode: 'cycle',
        sessionId: 'cc_seed',
        abcClass: 'A',
      },
    ];
  }
  if (zoneId === 'cold') {
    return [
      {
        id: 'cc_cold_1',
        createdAt: `${today} 09:00`,
        palletId: 'cold_p1',
        palletCode: 'PL-0001',
        lpnCode: 'LPN-KL-0001',
        lotNumber: 'TX-260610-001',
        itemName: 'Sữa chua uống Probi 65ml',
        locationCode: 'C-01-01-01',
        bookQty: 80,
        countedQty: null,
        status: 'pending',
        auditor: '',
        note: 'Kiểm kê luân phiên nhóm A theo ABC (đếm mù)',
        countMode: 'cycle',
        sessionId: 'cc_seed',
        abcClass: 'A',
      },
    ];
  }
  return [
    {
      id: 'cc_1',
      createdAt: `${today} 09:00`,
      palletId: 'p1',
      palletCode: 'PL-0001',
      lpnCode: 'LPN-2612-0001',
      lotNumber: 'HH-261120-001',
      itemName: 'Mì gói Hảo Hảo Tôm Chua Cay',
      locationCode: 'A-01-01-01',
      bookQty: 120,
      countedQty: null,
      status: 'pending',
      auditor: '',
      note: 'Kiểm kê luân phiên nhóm A theo ABC (đếm mù)',
      countMode: 'cycle',
      sessionId: 'cc_seed',
      abcClass: 'A',
    },
  ];
}

export function createInitialCycleCounts(): CycleCountTask[] {
  return createInitialCycleCountsForZone('normal');
}
