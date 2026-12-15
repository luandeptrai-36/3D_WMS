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
    return new THREE.Vector3(-Math.max(3.5, p.plL * 2.5), p.plH / 2, p.W * 0.5);
  }
  return new THREE.Vector3(p.L * 0.5, p.plH / 2, -Math.max(3.5, p.plL * 2.5));
}

export function getStagingZonePos(p: WarehouseParams, layout: WarehouseLayout): THREE.Vector3 {
  const dock = getDockWorldPos(p, layout);
  if (layout.alongLength) {
    return new THREE.Vector3(dock.x, 0, Math.max(3.5, p.W * 0.2));
  }
  return new THREE.Vector3(Math.max(3.5, p.L * 0.2), 0, dock.z);
}

export function getQuarantineZonePos(p: WarehouseParams, layout: WarehouseLayout): THREE.Vector3 {
  const dock = getDockWorldPos(p, layout);
  if (layout.alongLength) {
    return new THREE.Vector3(dock.x, 0, Math.min(p.W - 3.5, p.W * 0.82));
  }
  return new THREE.Vector3(Math.min(p.L - 3.5, p.L * 0.82), 0, dock.z);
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
  const prioritySort = (a: PalletRecord, b: PalletRecord): number => {
    if (zoneRule === 'FEFO') {
      const expA = a.expiry || '9999-12-31';
      const expB = b.expiry || '9999-12-31';
      if (expA !== expB) return expA.localeCompare(expB);
      return (a.dateIn || '').localeCompare(b.dateIn || '');
    }
    if (zoneRule === 'LIFO') {
      const dA = a.mfgDate || a.dateIn || '';
      const dB = b.mfgDate || b.dateIn || '';
      if (dA !== dB) return dB.localeCompare(dA); // newest first -> front/top
      return (b.lotNumber || '').localeCompare(a.lotNumber || '');
    }
    // FIFO
    const dA = a.dateIn || a.mfgDate || '';
    const dB = b.dateIn || b.mfgDate || '';
    if (dA !== dB) return dA.localeCompare(dB);
    return (a.lotNumber || '').localeCompare(b.lotNumber || '');
  };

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

  return eligible.sort((a, b) => {
    if (strategy === 'FEFO') {
      const expA = a.expiry || '9999-12-31';
      const expB = b.expiry || '9999-12-31';
      if (expA !== expB) return expA.localeCompare(expB);
      return (a.dateIn || '').localeCompare(b.dateIn || '');
    }
    if (strategy === 'LIFO') {
      const dA = a.mfgDate || a.dateIn || '';
      const dB = b.mfgDate || b.dateIn || '';
      if (dA !== dB) return dB.localeCompare(dA);
      return (b.lotNumber || '').localeCompare(a.lotNumber || '');
    }
    // FIFO
    const dA = a.dateIn || a.mfgDate || '';
    const dB = b.dateIn || b.mfgDate || '';
    if (dA !== dB) return dA.localeCompare(dB);
    return (a.lotNumber || '').localeCompare(b.lotNumber || '');
  });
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
  if (zoneId === 'material') {
    return [
      {
        id: 'mat_p1',
        code: 'VL-0001',
        productGroup: 'PVC',
        lpnCode: 'LPN-VL-0001',
        lotNumber: 'PVC-261215-001',
        supplierLot: 'SP-PVC-01',
        mfgDate: '2026-12-15',
        name: 'Hạt nhựa nguyên sinh PVC',
        dateIn: '2026-12-15',
        dateOut: '',
        qty: 40,
        unit: 'bao',
        price: 680000,
        unitWeight: 25,
        expiry: '2029-12-15',
        note: 'Lô SX mới nhất - Xếp phía trước/tầng trên theo LIFO (Nhóm A)',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51F-554.56',
        company: 'AZ Logistics',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-091',
        putAwayVerified: true,
        slotIndex: 0,
        movementHistory: [
          {
            id: 'm_mat_1',
            time: '2026-12-15 08:20',
            action: 'PUT_AWAY',
            fromLoc: 'Staging Area',
            toLoc: 'A1-T1',
            actor: 'Nguyễn Văn Hùng (Xe nâng)',
            note: 'Cất lô PVC-261215-001 ưu tiên phía trước theo LIFO',
          },
        ],
      },
      {
        id: 'mat_p2',
        code: 'VL-0002',
        productGroup: 'PVC',
        lpnCode: 'LPN-VL-0002',
        lotNumber: 'PVC-261201-002',
        supplierLot: 'SP-PVC-00',
        mfgDate: '2026-12-01',
        name: 'Hạt nhựa nguyên sinh PVC (Lô cũ)',
        dateIn: '2026-12-02',
        dateOut: '',
        qty: 32,
        unit: 'bao',
        price: 620000,
        unitWeight: 25,
        expiry: '2029-12-01',
        note: 'Lô nhập trước - Đẩy lùi về sau theo nguyên tắc LIFO',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Lê Anh Thư',
        truckPlate: '51F-554.56',
        company: 'AZ Logistics',
        qcStatus: 'available',
        qcInspector: 'Trần Thị Mai (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-085',
        putAwayVerified: true,
        slotIndex: 12,
        movementHistory: [],
      },
      {
        id: 'mat_p3',
        code: 'VL-0003',
        productGroup: 'TC',
        lpnCode: 'LPN-VL-0003',
        lotNumber: 'TC-261214-001',
        supplierLot: 'HP-STEEL-14',
        mfgDate: '2026-12-14',
        name: 'Thép cuộn cán nguội Hòa Phát',
        dateIn: '2026-12-14',
        dateOut: '',
        qty: 12,
        unit: 'cuộn',
        price: 3850000,
        unitWeight: 180,
        expiry: '2030-12-14',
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
        slotIndex: 1,
        movementHistory: [],
      },
      {
        id: 'mat_p4',
        code: 'VL-0004',
        productGroup: 'XM',
        lpnCode: 'LPN-VL-0004',
        lotNumber: 'XM-261125-001',
        supplierLot: 'HT-CEM-25',
        mfgDate: '2026-11-25',
        name: 'Xi măng PCB40 Hà Tiên',
        dateIn: '2026-11-26',
        dateOut: '',
        qty: 40,
        unit: 'bao',
        price: 92000,
        unitWeight: 50,
        expiry: '2027-05-25',
        note: 'Nhóm C - Bố trí khu vực sau/tầng cao',
        receiverName: 'Trần Văn Hùng',
        delivererName: 'Đỗ Hoàng Nam',
        truckPlate: '60C-319.44',
        company: 'Tân Cảng Express',
        qcStatus: 'available',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'normal',
        asnCode: 'ASN-VL-082',
        putAwayVerified: true,
        slotIndex: 22,
        movementHistory: [],
      },
      {
        id: 'mat_p5',
        code: 'VL-0005',
        productGroup: 'GM',
        lpnCode: 'LPN-VL-0005',
        lotNumber: 'GM-261210-001',
        supplierLot: 'VIG-10',
        mfgDate: '2026-12-10',
        name: 'Gạch men ốp lát 60x60 Viglacera',
        dateIn: '2026-12-11',
        dateOut: '',
        qty: 50,
        unit: 'thùng',
        price: 195000,
        unitWeight: 22,
        expiry: '2031-12-10',
        note: 'Nhóm B trung gian',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Phạm Quốc Bảo',
        truckPlate: '51C-882.10',
        company: 'Vận tải Miền Nam',
        qcStatus: 'quarantine',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'fragile',
        asnCode: 'ASN-VL-088',
        putAwayVerified: true,
        slotIndex: 14,
        movementHistory: [],
      },
    ];
  }

  if (zoneId === 'cold') {
    return [
      {
        id: 'cold_p1',
        code: 'KL-0001',
        productGroup: 'TX',
        lpnCode: 'LPN-KL-0001',
        lotNumber: 'TX-260610-001',
        supplierLot: 'THP-09',
        mfgDate: '2026-06-10',
        name: 'Sữa chua uống Probi 65ml',
        dateIn: '2026-12-01',
        dateOut: '',
        qty: 80,
        unit: 'thùng',
        price: 220000,
        unitWeight: 6.5,
        expiry: '2027-01-12',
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
        slotIndex: 0,
        movementHistory: [],
      },
      {
        id: 'cold_p2',
        code: 'KL-0002',
        productGroup: 'DL',
        lpnCode: 'LPN-KL-0002',
        lotNumber: 'DL-261015-001',
        supplierLot: 'DL-VN-882',
        mfgDate: '2026-10-15',
        name: 'Sữa tươi thanh trùng Dutch Lady 1L',
        dateIn: '2026-12-05',
        dateOut: '',
        qty: 60,
        unit: 'thùng',
        price: 390000,
        unitWeight: 12,
        expiry: '2027-04-15',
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
        slotIndex: 1,
        movementHistory: [],
      },
      {
        id: 'cold_p3',
        code: 'KL-0003',
        productGroup: 'CH',
        lpnCode: 'LPN-KL-0003',
        lotNumber: 'CH-261212-001',
        supplierLot: 'SAL-NW-12',
        mfgDate: '2026-12-12',
        name: 'Cá hồi Phi lê Na Uy (-18°C)',
        dateIn: '2026-12-13',
        dateOut: '',
        qty: 45,
        unit: 'thùng',
        price: 1650000,
        unitWeight: 10,
        expiry: '2027-09-20',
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
        slotIndex: 10,
        movementHistory: [],
      },
      {
        id: 'cold_p4',
        code: 'KL-0004',
        productGroup: 'BA',
        lpnCode: 'LPN-KL-0004',
        lotNumber: 'BA-261118-001',
        supplierLot: 'ANC-1118',
        mfgDate: '2026-11-18',
        name: 'Bơ lạt Anchor New Zealand 5kg',
        dateIn: '2026-12-08',
        dateOut: '',
        qty: 30,
        unit: 'thùng',
        price: 410000,
        unitWeight: 5,
        expiry: '2027-06-30',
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
        slotIndex: 11,
        movementHistory: [],
      },
      {
        id: 'cold_p5',
        code: 'KL-0005',
        productGroup: 'KC',
        lpnCode: 'LPN-KL-0005',
        lotNumber: 'KC-261102-001',
        supplierLot: 'KCN-02',
        mfgDate: '2026-11-02',
        name: 'Kem viên Vani hộp nhỏ',
        dateIn: '2026-11-28',
        dateOut: '',
        qty: 20,
        unit: 'thùng',
        price: 110000,
        unitWeight: 4,
        expiry: '2027-05-15',
        note: 'Nhóm C giá trị thấp - Khu vực sau/tầng cao',
        receiverName: 'Nguyễn Minh Tuấn',
        delivererName: 'Đỗ Hoàng Nam',
        truckPlate: '60C-319.44',
        company: 'ColdChain VN',
        qcStatus: 'quarantine',
        qcInspector: 'Lê Minh Khôi (QC)',
        storageType: 'cold',
        asnCode: 'ASN-KL-080',
        putAwayVerified: true,
        slotIndex: 20,
        movementHistory: [],
      },
    ];
  }

  // Default: 'normal' (Kho thường - FIFO + ABC)
  return [
    {
      id: 'p1',
      code: 'PL-0001',
      productGroup: 'HH',
      lpnCode: 'LPN-2612-0001',
      lotNumber: 'HH-261120-001',
      supplierLot: 'ACE-2611',
      mfgDate: '2026-11-20',
      name: 'Mì gói Hảo Hảo Tôm Chua Cay',
      dateIn: '2026-12-01',
      dateOut: '',
      qty: 120,
      unit: 'thùng',
      price: 118000,
      unitWeight: 3.2,
      expiry: '2027-05-20',
      note: 'Nhập trước (FIFO) - Nhóm A gần cửa xuất/nhập',
      receiverName: 'Nguyễn Minh Tuấn',
      delivererName: 'Lê Anh Thư',
      truckPlate: '51F-554.56',
      company: 'AZ Logistics',
      qcStatus: 'available',
      qcInspector: 'Trần Thị Mai (QC)',
      storageType: 'fragile',
      asnCode: 'ASN-2026-081',
      putAwayVerified: true,
      slotIndex: 0,
      movementHistory: [
        {
          id: 'm1',
          time: `${today} 08:15`,
          action: 'QC_PASSED',
          fromLoc: 'Dock 01',
          toLoc: 'Staging Area',
          actor: 'Trần Thị Mai (QC)',
          note: 'Đạt kiểm định mẫu, cấp mã lô HH-261120-001',
        },
        {
          id: 'm2',
          time: `${today} 08:32`,
          action: 'PUT_AWAY',
          fromLoc: 'Staging Area',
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
      lotNumber: 'DN-261205-001',
      supplierLot: 'NEP-901',
      mfgDate: '2026-12-05',
      name: 'Dầu ăn Neptune Light 2L',
      dateIn: '2026-12-06',
      dateOut: '',
      qty: 75,
      unit: 'thùng',
      price: 495000,
      unitWeight: 12,
      expiry: '2028-06-05',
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
      slotIndex: 1,
      movementHistory: [],
    },
    {
      id: 'p3',
      code: 'PL-0003',
      productGroup: 'NM',
      lpnCode: 'LPN-2612-0003',
      lotNumber: 'NM-261208-001',
      supplierLot: 'MSN-1208',
      mfgDate: '2026-12-08',
      name: 'Nước mắm Nam Ngư Đệ Nhị',
      dateIn: '2026-12-09',
      dateOut: '',
      qty: 50,
      unit: 'thùng',
      price: 215000,
      unitWeight: 9.5,
      expiry: '2028-02-08',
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
      slotIndex: 10,
      movementHistory: [],
    },
    {
      id: 'p4',
      code: 'PL-0004',
      productGroup: 'PP',
      lpnCode: 'LPN-2612-0004',
      lotNumber: 'PP-261212-001',
      supplierLot: 'PUL-12',
      mfgDate: '2026-12-12',
      name: 'Khăn giấy hộp Pulppy Classic',
      dateIn: '2026-12-13',
      dateOut: '',
      qty: 35,
      unit: 'thùng',
      price: 98000,
      unitWeight: 4.5,
      expiry: '2029-12-12',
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
      slotIndex: 22,
      movementHistory: [],
    },
    {
      id: 'p5',
      code: 'PL-0005',
      productGroup: 'DB',
      lpnCode: 'LPN-2612-0005',
      lotNumber: 'DB-261214-001',
      supplierLot: 'BHS-14',
      mfgDate: '2026-12-14',
      name: 'Đường tinh luyện Biên Hòa 1kg',
      dateIn: '2026-12-14',
      dateOut: '',
      qty: 28,
      unit: 'bao',
      price: 112000,
      unitWeight: 20,
      expiry: '2027-12-14',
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
        qcInspector: 'Lê Minh Khôi (QC)',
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
        qcInspector: 'Trần Thị Mai (QC)',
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
      qcInspector: 'Trần Thị Mai (QC)',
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
