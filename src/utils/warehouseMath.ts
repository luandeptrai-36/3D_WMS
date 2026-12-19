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

export const WAREHOUSE_ZONES: Record<WarehouseZoneId, WarehouseZoneMeta> = {
  normal: {
    id: 'normal',
    label: 'Kho thường',
    rule: 'FIFO',
    ruleTitle: 'FIFO + ABC (80/20)',
    ruleDesc:
      'Ưu tiên xếp từ cửa kho tiến dần vào trong, tầng dưới trước tầng trên sau. Nhóm A (70–80% giá trị) đặt gần cửa xuất/nhập; B vùng giữa; C vùng xa/tầng cao.',
    defaultStorageType: 'normal',
  },
  material: {
    id: 'material',
    label: 'Kho vật liệu',
    rule: 'LIFO',
    ruleTitle: 'LIFO + ABC (80/20)',
    ruleDesc:
      'Hàng hóa mới SX/nhập xếp phía trên hoặc phía trước hàng lưu trữ trước đó. Nhóm A gần cửa; B trung gian; C vùng xa/tầng cao.',
    defaultStorageType: 'normal',
  },
  cold: {
    id: 'cold',
    label: 'Kho lạnh',
    rule: 'FEFO',
    ruleTitle: 'FEFO + ABC (80/20)',
    ruleDesc:
      'Sản phẩm hạn sử dụng ít hơn đặt phía trước để xuất trước, HSD dài hơn đẩy lùi về sau. Kết hợp phân vùng giá trị ABC (80/20).',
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
  A: 0xff7a29, // Cam nổi bật - Nhóm A (70-80% giá trị, gần cửa)
  B: 0x4d8fb5, // Xanh thép - Nhóm B (15-25% giá trị, trung gian)
  C: 0x707882, // Xám công nghiệp - Nhóm C (5-10% giá trị, xa / tầng cao)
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
  totalValue: number;
  totalItems: number;
  summary: Record<AbcClass, AbcGroupStat>;
}

/**
 * ABC Analysis (80/20 Pareto rule) across in-stock pallets:
 * - Nhóm A: Top items accounting for ~70-80% of total value (10-20% items) -> Near Dock
 * - Nhóm B: Middle items accounting for ~15-25% of value (~30% items) -> Middle Zone
 * - Nhóm C: Remaining ~5-10% of value (~50-60% items) -> Back / Upper Tiers
 */
export function computeAbcClassification(pallets: PalletRecord[]): AbcAnalysisResult {
  const inStock = pallets.filter((p) => !p.dateOut);
  const classMap = new Map<string, AbcClass>();

  const summary: Record<AbcClass, AbcGroupStat> = {
    A: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
    B: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
    C: { count: 0, itemPct: 0, value: 0, valuePct: 0 },
  };

  if (inStock.length === 0) {
    return { classMap, totalValue: 0, totalItems: 0, summary };
  }

  const withVal = inStock
    .map((p) => ({
      pallet: p,
      value: Math.max(0, (p.qty || 0) * (p.price || 0)),
    }))
    .sort((a, b) => b.value - a.value);

  const totalValue = withVal.reduce((s, item) => s + item.value, 0);
  const totalItems = withVal.length;

  let runningVal = 0;
  withVal.forEach((entry, idx) => {
    let cls: AbcClass;
    if (entry.pallet.abcClass) {
      cls = entry.pallet.abcClass;
    } else if (totalValue <= 0) {
      const rankPct = (idx + 1) / totalItems;
      cls = rankPct <= 0.2 ? 'A' : rankPct <= 0.5 ? 'B' : 'C';
    } else {
      const prevRatio = runningVal / totalValue;
      if (idx === 0 || prevRatio < 0.78) {
        cls = 'A';
      } else if (prevRatio < 0.94) {
        cls = 'B';
      } else {
        cls = 'C';
      }
    }
    runningVal += entry.value;
    classMap.set(entry.pallet.id, cls);
    summary[cls].count += 1;
    summary[cls].value += entry.value;
  });

  (['A', 'B', 'C'] as AbcClass[]).forEach((cls) => {
    summary[cls].itemPct = totalItems > 0 ? (summary[cls].count / totalItems) * 100 : 0;
    summary[cls].valuePct = totalValue > 0 ? (summary[cls].value / totalValue) * 100 : 0;
  });

  return { classMap, totalValue, totalItems, summary };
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
    const cls = abcClass || p.abcClass || 'C';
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

export function locLabel(row: number, col: number, lvl: number): string {
  return `${numberToLetters(row + 1)}${col + 1}-T${lvl + 1}`;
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

/**
 * Computes column range [colStart, colEnd] for an ABC class across the rack depth:
 * - Nhóm A: Near Dock (front 30% columns, min 1)
 * - Nhóm B: Middle Zone (next 35% columns)
 * - Nhóm C: Back / Upper Zone (remaining columns)
 */
function getAbcColumnBands(perRow: number): Record<AbcClass, number[]> {
  const allCols = Array.from({ length: perRow }, (_, i) => i);
  if (perRow <= 2) {
    return { A: allCols, B: allCols, C: [...allCols].reverse() };
  }
  const aEnd = Math.max(1, Math.round(perRow * 0.3));
  const bEnd = Math.max(aEnd + 1, Math.round(perRow * 0.65));

  const colsA = allCols.slice(0, aEnd);
  const colsB = allCols.slice(aEnd, Math.min(perRow, bEnd));
  const colsC = allCols.slice(Math.min(perRow, bEnd));

  return {
    A: [...colsA, ...colsB, ...colsC],
    B: [...(colsB.length ? colsB : colsA), ...colsA, ...colsC],
    C: [...(colsC.length ? colsC : allCols.slice(-1)), ...colsB.slice().reverse(), ...colsA.slice().reverse()],
  };
}

/**
 * Generates ordered slot indices following:
 * 1) ABC Zone column preference (A near dock, B mid, C back/high)
 * 2) Warehouse Rule (FIFO / LIFO / FEFO) + Storage Condition (fragile -> ground tier)
 */
function buildOrderedSlotCandidates(
  layout: WarehouseLayout,
  storageType: StorageType,
  zoneRule: WarehouseRule,
  abcClass: AbcClass
): number[] {
  if (layout.total <= 0) return [];

  const bands = getAbcColumnBands(layout.perRow);
  const colOrder = bands[abcClass];

  const rowOrder: number[] = [];
  if (storageType === 'cold') {
    for (let r = 0; r < layout.numRows; r++) rowOrder.push(r);
  } else {
    for (let r = 0; r < layout.numRows; r++) rowOrder.push(r);
  }

  const lvlAsc = Array.from({ length: layout.levels }, (_, l) => l);
  const lvlDesc = [...lvlAsc].reverse();

  // For C items, prefer higher tiers first to save lower accessible space unless fragile
  const lvlOrder =
    storageType === 'fragile'
      ? lvlAsc
      : zoneRule === 'LIFO'
      ? lvlDesc
      : abcClass === 'C'
      ? lvlDesc
      : lvlAsc;

  const result: number[] = [];

  if (storageType === 'fragile') {
    for (const lvl of lvlAsc) {
      for (const col of colOrder) {
        for (const row of rowOrder) {
          result.push(rclToSlotIndex(row, col, lvl, layout));
        }
      }
    }
    return result;
  }

  for (const col of colOrder) {
    for (const lvl of lvlOrder) {
      for (const row of rowOrder) {
        result.push(rclToSlotIndex(row, col, lvl, layout));
      }
    }
  }
  return result;
}

/**
 * Step 5 Put-away Algorithm (ABC + FIFO / LIFO / FEFO):
 * Suggests an optimal free slot enforcing single-lot-per-slot.
 */
export function suggestPutAwaySlot(
  layout: WarehouseLayout,
  usedSlots: Set<number>,
  storageType: StorageType = 'normal',
  zoneRule: WarehouseRule = 'FIFO',
  abcClass: AbcClass = 'B'
): number | null {
  const candidates = buildOrderedSlotCandidates(layout, storageType, zoneRule, abcClass);
  for (const idx of candidates) {
    if (!usedSlots.has(idx)) return idx;
  }
  return null;
}

/**
 * Full 3D Auto-Slotting Engine:
 * Re-slots all in-stock pallets in the current warehouse according to:
 * - ABC (80/20 value classification: A near dock, B middle, C back/high)
 * - Warehouse rule:
 *   - FIFO (Kho thường): Oldest first -> dock inward, lower tiers first
 *   - LIFO (Kho vật liệu): Newest MFG/dateIn placed in front/upper tiers, older pushed back/down
 *   - FEFO (Kho lạnh): Earliest expiry placed in front, longer expiry pushed back
 */
export function arrangeWarehouseSlots(
  pallets: PalletRecord[],
  layout: WarehouseLayout,
  zoneId: WarehouseZoneId
): PalletRecord[] {
  if (layout.total <= 0) return pallets;
  const zoneRule = WAREHOUSE_ZONES[zoneId].rule;
  const abcResult = computeAbcClassification(pallets);
  const inStock = pallets.filter((p) => !p.dateOut);

  // Sort pallets inside each ABC priority tier by zoneRule
  const prioritySort = (a: PalletRecord, b: PalletRecord): number =>
    comparePalletsByRule(a, b, zoneRule);

  const used = new Set<number>();
  const newSlotById = new Map<string, number>();

  for (const cls of ['A', 'B', 'C'] as AbcClass[]) {
    const group = inStock
      .filter((p) => (abcResult.classMap.get(p.id) || 'C') === cls)
      .sort(prioritySort);

    for (const p of group) {
      const slot = suggestPutAwaySlot(
        layout,
        used,
        p.storageType || (zoneId === 'cold' ? 'cold' : 'normal'),
        zoneRule,
        cls
      );
      if (slot !== null) {
        used.add(slot);
        newSlotById.set(p.id, slot);
      }
    }
  }

  return pallets.map((p) => {
    if (p.dateOut) return p;
    const assignedSlot = newSlotById.get(p.id);
    const assignedAbc = abcResult.classMap.get(p.id);
    return {
      ...p,
      abcClass: p.abcClass || assignedAbc,
      slotIndex: typeof assignedSlot === 'number' ? assignedSlot : p.slotIndex,
    };
  });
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
    if (st.out || st.effectiveQc !== 'available') return false;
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

export function resolveSlotAssignments(
  pallets: PalletRecord[],
  capacity: number
): Map<string, number> {
  const map = new Map<string, number>();
  if (capacity <= 0) return map;

  const used = new Set<number>();
  const inStock = pallets.filter((p) => !p.dateOut);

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
  orientation: 'length',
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
        code: 'VL-0001',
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
            toLoc: 'A1-T4',
            actor: 'Nguyễn Văn Hùng (Xe nâng)',
            note: 'Cất lô PVC ưu tiên phía trên/phía trước theo LIFO',
          },
        ],
      },
      {
        id: 'mat_p2',
        code: 'VL-0002',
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
        code: 'VL-0003',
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
        code: 'VL-0004',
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
        code: 'VL-0005',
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
        code: 'KL-0001',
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
        code: 'KL-0002',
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
        code: 'KL-0003',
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
        code: 'KL-0004',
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
        code: 'KL-0005',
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

  // Default: 'normal' (Kho thường - FIFO + ABC)
  const d14 = shiftDaysISO(today, -14);
  const d9 = shiftDaysISO(today, -9);
  const d6 = shiftDaysISO(today, -6);
  const d2 = shiftDaysISO(today, -2);
  const d1 = shiftDaysISO(today, -1);
  return [
    {
      id: 'p1',
      code: 'PL-0001',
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
          toLoc: 'A1-T1',
          actor: 'Nguyễn Văn Hùng (Xe nâng)',
          note: 'Xếp FIFO tầng dưới gần cửa kho',
        },
      ],
    },
    {
      id: 'p2',
      code: 'PL-0002',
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
        palletCode: 'VL-0001',
        lpnCode: 'LPN-VL-0001',
        lotNumber: 'PVC-261215-001',
        itemName: 'Hạt nhựa nguyên sinh PVC',
        locationCode: 'A1-T1',
        bookQty: 40,
        countedQty: null,
        status: 'pending',
        auditor: 'Phạm Văn Minh',
        note: 'Kiểm kê mù định kỳ nhóm A kho vật liệu',
      },
    ];
  }
  if (zoneId === 'cold') {
    return [
      {
        id: 'cc_cold_1',
        createdAt: `${today} 09:00`,
        palletId: 'cold_p1',
        palletCode: 'KL-0001',
        lpnCode: 'LPN-KL-0001',
        lotNumber: 'TX-260610-001',
        itemName: 'Sữa chua uống Probi 65ml',
        locationCode: 'A1-T1',
        bookQty: 80,
        countedQty: null,
        status: 'pending',
        auditor: 'Phạm Văn Minh',
        note: 'Kiểm kê mù định kỳ kho lạnh FEFO',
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
      locationCode: 'A1-T1',
      bookQty: 120,
      countedQty: null,
      status: 'pending',
      auditor: 'Phạm Văn Minh',
      note: 'Kiểm kê định kỳ nhóm A kho thường',
    },
  ];
}

export function createInitialCycleCounts(): CycleCountTask[] {
  return createInitialCycleCountsForZone('normal');
}
