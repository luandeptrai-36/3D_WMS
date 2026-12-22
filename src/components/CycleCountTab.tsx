import React, { useEffect, useMemo, useState } from 'react';
import {
  AbcClass,
  CycleCountTask,
  PalletRecord,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  DEFAULT_PARAMS,
  WAREHOUSE_ZONES,
  computeAbcClassification,
  computeLayout,
  fmtDate,
  fmtVND,
  locLabel,
  nowLocalISO,
  palletStatus,
  rclToSlotIndex,
  resolveSlotAssignments,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Lock,
  MapPin,
  RotateCcw,
} from 'lucide-react';

interface CycleCountTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  cycleCounts: CycleCountTask[];
  onAddCycleCountBatch: (tasks: CycleCountTask[]) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onLocateIn3D: (palletId: string) => void;
  layout?: WarehouseLayout;
  slotAssignments?: Map<string, number>;
}

type SlotState = 'in_use' | 'empty' | 'expiring' | 'locked';

interface WarehouseSlotEntry {
  key: string;
  slotIndex?: number;
  locationCode: string;
  pallet?: PalletRecord;
  abcClass?: AbcClass;
  slotState: SlotState;
  isRackSlot: boolean;
}

interface CountSessionSummary {
  sessionId: string;
  countMode: 'cycle' | 'full';
  createdAt: string;
  auditor: string;
  abcClasses: AbcClass[];
  total: number;
  occupiedCount: number;
  emptyCount: number;
  done: number;
  matchCount: number;
  varianceCount: number;
  pendingCount: number;
  unfinishedCount: number;
  cancelledCount: number;
  totalBookQty: number;
  totalCountedQty: number;
  varianceValue: number;
  pct: number;
  isCompleted: boolean;
}

const ABC_BADGE_STYLE: Record<AbcClass, string> = {
  A: 'bg-[#ffedd5] text-[#c2410c]',
  B: 'bg-[#e0f2fe] text-[#075985]',
  C: 'bg-[#f1f5f9] text-[#475569]',
};

const SLOT_STATE_META: Record<SlotState, { label: string; cls: string }> = {
  in_use: { label: 'Đang dùng', cls: 'bg-[#ccfbf1] text-[#0f766e]' },
  empty: { label: 'Trống', cls: 'bg-[#f1f5f9] text-[#475569]' },
  expiring: { label: 'Cận hạn', cls: 'bg-[#ffedd5] text-[#c2410c]' },
  locked: { label: 'Khóa', cls: 'bg-[#fee2e2] text-[#b91c1c]' },
};

const ABC_CADENCE_LABEL: Record<AbcClass, string> = {
  A: '1 lần / tháng',
  B: '1 lần / quý',
  C: '1 lần / 6 tháng',
};

const ABC_ORDER: Record<AbcClass, number> = { A: 0, B: 1, C: 2 };

function computeSlotState(pallet?: PalletRecord): SlotState {
  if (!pallet) return 'empty';
  if (pallet.slotLocked) return 'locked';
  const st = palletStatus(pallet);
  if (st.expiryState === 'expiring' || st.expiryState === 'expired') {
    return 'expiring';
  }
  return 'in_use';
}

function isEmptySlotTask(cc: CycleCountTask): boolean {
  return !cc.palletId && Boolean(cc.isSlot);
}

function isLegacyTask(cc: CycleCountTask): boolean {
  return typeof cc.slotIndex !== 'number' && !cc.isSlot;
}

export const CycleCountTab: React.FC<CycleCountTabProps> = ({
  zoneId,
  pallets,
  cycleCounts,
  onAddCycleCountBatch,
  onUpdateCycleCount,
  onLocateIn3D,
  layout,
  slotAssignments,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const [countMode, setCountMode] = useState<'cycle' | 'full'>('cycle');
  const [selectedAbcGroups, setSelectedAbcGroups] = useState<AbcClass[]>(['A', 'B', 'C']);
  const [ccAuditor, setCcAuditor] = useState('Phạm Văn Minh');
  const [skipUnfinishedPallets, setSkipUnfinishedPallets] = useState(false);
  const [includeEmptySlots, setIncludeEmptySlots] = useState(true);
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>({});

  const [filterSession, setFilterSession] = useState<string>('all');
  const [filterAbc, setFilterAbc] = useState<'all' | AbcClass>('all');
  const [filterStatus, setFilterStatus] = useState<
    'all' | CycleCountTask['status']
  >('all');

  useEffect(() => {
    setFilterSession('all');
    setFilterAbc('all');
    setFilterStatus('all');
  }, [zoneId]);

  const effLayout = useMemo(
    () => layout ?? computeLayout(DEFAULT_PARAMS),
    [layout]
  );
  const effSlotAssignments = useMemo(
    () => slotAssignments ?? resolveSlotAssignments(pallets, effLayout.total),
    [slotAssignments, pallets, effLayout.total]
  );

  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const palletById = useMemo(() => {
    const map = new Map<string, PalletRecord>();
    for (const p of pallets) map.set(p.id, p);
    return map;
  }, [pallets]);

  const inStockPallets = useMemo(
    () =>
      pallets.filter(
        (p) => !palletStatus(p).out && !p.staged && p.putAwayVerified !== false
      ),
    [pallets]
  );

  const getPalletAbc = (p: PalletRecord): AbcClass =>
    abcResult.classMap.get(p.id) || p.abcClass || 'C';

  // Complete warehouse map in inspection walk order: dãy 01 -> cuối, khoang 01 -> cuối, tầng 01 -> cuối
  const warehouseSlots = useMemo<WarehouseSlotEntry[]>(() => {
    const slotToPallet = new Map<number, PalletRecord>();
    const placedIds = new Set<string>();
    for (const p of inStockPallets) {
      const sIdx = effSlotAssignments.get(p.id);
      if (typeof sIdx === 'number' && sIdx >= 0 && sIdx < effLayout.total && !slotToPallet.has(sIdx)) {
        slotToPallet.set(sIdx, p);
        placedIds.add(p.id);
      }
    }

    const entries: WarehouseSlotEntry[] = [];
    for (let row = 0; row < effLayout.numRows; row++) {
      for (let col = 0; col < effLayout.perRow; col++) {
        for (let lvl = 0; lvl < effLayout.levels; lvl++) {
          const sIdx = rclToSlotIndex(row, col, lvl, effLayout);
          const pallet = slotToPallet.get(sIdx);
          entries.push({
            key: `slot_${sIdx}`,
            slotIndex: sIdx,
            locationCode: locLabel(row, col, lvl, zoneId),
            pallet,
            abcClass: pallet ? getPalletAbc(pallet) : undefined,
            slotState: computeSlotState(pallet),
            isRackSlot: true,
          });
        }
      }
    }

    // Preserve any in-stock pallet not currently assigned to a rack slot
    for (const p of inStockPallets) {
      if (!placedIds.has(p.id)) {
        entries.push({
          key: `unslotted_${p.id}`,
          slotIndex: undefined,
          locationCode: 'Ngoài kệ',
          pallet: p,
          abcClass: getPalletAbc(p),
          slotState: computeSlotState(p),
          isRackSlot: false,
        });
      }
    }

    return entries;
  }, [inStockPallets, effSlotAssignments, effLayout, zoneId, abcResult]);

  // Warehouse slot-map KPI statistics
  const mapStats = useMemo(() => {
    let empty = 0;
    let expiring = 0;
    let locked = 0;
    let occupiedRack = 0;
    for (const entry of warehouseSlots) {
      if (!entry.isRackSlot) continue;
      if (!entry.pallet) {
        empty += 1;
      } else {
        occupiedRack += 1;
        if (entry.slotState === 'locked') locked += 1;
        else if (entry.slotState === 'expiring') expiring += 1;
      }
    }
    const total = effLayout.total;
    const fillRatio = total > 0 ? (occupiedRack / total) * 100 : 0;
    return { total, occupiedRack, empty, expiring, locked, fillRatio };
  }, [warehouseSlots, effLayout.total]);

  const excludedStats = useMemo(() => {
    let pendingPutaway = 0;
    let staged = 0;
    let out = 0;
    for (const p of pallets) {
      if (palletStatus(p).out) {
        out += 1;
      } else if (p.staged) {
        staged += 1;
      } else if (p.putAwayVerified === false) {
        pendingPutaway += 1;
      }
    }
    return { pendingPutaway, staged, out };
  }, [pallets]);

  const unfinishedPalletIds = useMemo(() => {
    const ids = new Set<string>();
    for (const cc of cycleCounts) {
      if (
        cc.palletId &&
        (cc.status === 'pending' || cc.status === 'variance_pending')
      ) {
        ids.add(cc.palletId);
      }
    }
    return ids;
  }, [cycleCounts]);

  const sessions = useMemo<CountSessionSummary[]>(() => {
    const map = new Map<string, CountSessionSummary>();
    for (const cc of cycleCounts) {
      const sid = cc.sessionId || 'cc_lacuu';
      const mode: 'cycle' | 'full' = cc.countMode === 'full' ? 'full' : 'cycle';
      const emptyTask = isEmptySlotTask(cc);
      let item = map.get(sid);
      if (!item) {
        item = {
          sessionId: sid,
          countMode: mode,
          createdAt: cc.createdAt,
          auditor: cc.auditor,
          abcClasses: [],
          total: 0,
          occupiedCount: 0,
          emptyCount: 0,
          done: 0,
          matchCount: 0,
          varianceCount: 0,
          pendingCount: 0,
          unfinishedCount: 0,
          cancelledCount: 0,
          totalBookQty: 0,
          totalCountedQty: 0,
          varianceValue: 0,
          pct: 0,
          isCompleted: false,
        };
        map.set(sid, item);
      } else if (cc.createdAt > item.createdAt) {
        item.createdAt = cc.createdAt;
      }

      if (!emptyTask) {
        const cls: AbcClass = cc.abcClass || 'C';
        if (!item.abcClasses.includes(cls)) item.abcClasses.push(cls);
        item.occupiedCount += 1;
      } else {
        item.emptyCount += 1;
      }

      item.total += 1;
      if (cc.status === 'cancelled') {
        item.cancelledCount += 1;
        continue;
      }

      item.totalBookQty += cc.bookQty;
      if (cc.countedQty !== null) {
        item.totalCountedQty += cc.countedQty;
        if (!emptyTask) {
          const unitPrice = palletById.get(cc.palletId)?.price || 0;
          item.varianceValue += (cc.countedQty - cc.bookQty) * unitPrice;
        }
      }

      if (cc.status === 'pending') {
        item.pendingCount += 1;
        item.unfinishedCount += 1;
      } else if (cc.status === 'counted_match') {
        item.done += 1;
        item.matchCount += 1;
      } else if (cc.status === 'variance_pending') {
        item.varianceCount += 1;
        item.unfinishedCount += 1;
      } else if (cc.status === 'approved') {
        item.done += 1;
        item.varianceCount += 1;
      }
    }

    const list = Array.from(map.values());
    list.forEach((s) => {
      s.abcClasses.sort((a, b) => ABC_ORDER[a] - ABC_ORDER[b]);
      const activeTotal = s.total - s.cancelledCount;
      s.pct =
        activeTotal > 0
          ? Math.round((s.done / activeTotal) * 100)
          : s.total > 0
          ? 100
          : 0;
      s.isCompleted = activeTotal > 0 && s.unfinishedCount === 0;
    });
    return list;
  }, [cycleCounts, palletById]);

  const hasIncompleteFullSession = useMemo(
    () => sessions.some((s) => s.countMode === 'full' && s.unfinishedCount > 0),
    [sessions]
  );

  // Matching occupied slots count BEFORE skipUnfinished filter
  const modeMatchingOccupiedCount = useMemo(() => {
    const groupSet = new Set(selectedAbcGroups);
    return warehouseSlots.filter((entry) => {
      if (!entry.pallet) return false;
      if (countMode === 'full') return true;
      return Boolean(entry.abcClass && groupSet.has(entry.abcClass));
    }).length;
  }, [warehouseSlots, countMode, selectedAbcGroups]);

  // Exact preview targets in walk order (dãy -> khoang -> tầng)
  const targetSlots = useMemo<WarehouseSlotEntry[]>(() => {
    const groupSet = new Set(selectedAbcGroups);
    return warehouseSlots.filter((entry) => {
      if (!entry.pallet) {
        return countMode === 'full' && includeEmptySlots && entry.isRackSlot;
      }
      if (skipUnfinishedPallets && unfinishedPalletIds.has(entry.pallet.id)) {
        return false;
      }
      if (countMode === 'cycle') {
        return Boolean(entry.abcClass && groupSet.has(entry.abcClass));
      }
      return true;
    });
  }, [
    warehouseSlots,
    countMode,
    includeEmptySlots,
    selectedAbcGroups,
    skipUnfinishedPallets,
    unfinishedPalletIds,
  ]);

  const targetOccupiedCount = useMemo(
    () => targetSlots.filter((s) => Boolean(s.pallet)).length,
    [targetSlots]
  );
  const targetEmptyCount = targetSlots.length - targetOccupiedCount;

  const skippedUnfinishedCount = Math.max(
    0,
    modeMatchingOccupiedCount - targetOccupiedCount
  );

  const toggleAbcGroup = (cls: AbcClass) => {
    setSelectedAbcGroups((prev) =>
      prev.includes(cls) ? prev.filter((c) => c !== cls) : [...prev, cls]
    );
  };

  const handleCloseUnfinishedInSession = (sessionId: string) => {
    for (const cc of cycleCounts) {
      const sid = cc.sessionId || 'cc_lacuu';
      if (
        sid === sessionId &&
        (cc.status === 'pending' || cc.status === 'variance_pending')
      ) {
        onUpdateCycleCount({ ...cc, status: 'cancelled' });
      }
    }
  };

  const handleCreateSession = () => {
    if (targetSlots.length === 0) return;
    if (countMode === 'full' && hasIncompleteFullSession) return;
    const nowTs = Date.now();
    const sessionId = `${countMode === 'cycle' ? 'ccy' : 'full'}_${nowTs}`;
    const createdAt = nowLocalISO().replace('T', ' ');
    const auditorName = ccAuditor.trim() || 'Nhân viên kiểm kê';

    const newTasks: CycleCountTask[] = targetSlots.map((entry, idx) => {
      if (!entry.pallet) {
        return {
          id: `cc_${nowTs}_${idx}`,
          createdAt,
          palletId: '',
          palletCode: '',
          lpnCode: '',
          lotNumber: '—',
          itemName: '',
          locationCode: entry.locationCode,
          bookQty: 0,
          countedQty: null,
          status: 'pending',
          auditor: auditorName,
          countMode,
          sessionId,
          slotIndex: entry.slotIndex,
          isSlot: true,
          note: 'Xác nhận vị trí trống theo sơ đồ kho (Full Count)',
        };
      }
      const p = entry.pallet;
      const cls = entry.abcClass || getPalletAbc(p);
      return {
        id: `cc_${nowTs}_${idx}`,
        createdAt,
        palletId: p.id,
        palletCode: p.code,
        lpnCode: p.lpnCode || p.code,
        lotNumber: p.lotNumber || '—',
        itemName: p.name,
        locationCode: entry.locationCode,
        bookQty: p.qty,
        countedQty: null,
        status: 'pending',
        auditor: auditorName,
        countMode,
        sessionId,
        abcClass: cls,
        slotIndex: entry.slotIndex,
        isSlot: entry.isRackSlot,
        note:
          countMode === 'full'
            ? 'Kiểm kê toàn bộ theo sơ đồ kho (đếm mù)'
            : `Kiểm kê luân phiên nhóm ${cls} theo sơ đồ kho (đếm mù)`,
      };
    });

    onAddCycleCountBatch(newTasks);
    setFilterSession(sessionId);
    setFilterAbc('all');
    setFilterStatus('all');
  };

  const handleSubmitBlindCount = (task: CycleCountTask) => {
    const raw = ccCountInputs[task.id];
    const val = parseFloat(raw);
    if (!Number.isFinite(val) || val < 0) return;
    const isMatch = val === task.bookQty;
    onUpdateCycleCount({
      ...task,
      countedQty: val,
      status: isMatch ? 'counted_match' : 'variance_pending',
    });
  };

  const handleConfirmEmptySlot = (task: CycleCountTask) => {
    onUpdateCycleCount({
      ...task,
      countedQty: 0,
      status: 'counted_match',
    });
  };

  const pendingCount = useMemo(
    () => cycleCounts.filter((c) => c.status === 'pending').length,
    [cycleCounts]
  );
  const variancePendingCount = useMemo(
    () => cycleCounts.filter((c) => c.status === 'variance_pending').length,
    [cycleCounts]
  );

  const filteredTasks = useMemo(
    () =>
      cycleCounts.filter((cc) => {
        const sid = cc.sessionId || 'cc_lacuu';
        if (filterSession !== 'all' && sid !== filterSession) return false;
        if (filterAbc !== 'all') {
          if (isEmptySlotTask(cc)) return false;
          if ((cc.abcClass || 'C') !== filterAbc) return false;
        }
        if (filterStatus !== 'all' && cc.status !== filterStatus) return false;
        return true;
      }),
    [cycleCounts, filterSession, filterAbc, filterStatus]
  );

  const activeSession = useMemo(
    () =>
      filterSession !== 'all'
        ? sessions.find((s) => s.sessionId === filterSession) || null
        : null,
    [sessions, filterSession]
  );

  const isCreateDisabled =
    targetSlots.length === 0 ||
    (countMode === 'full' && hasIncompleteFullSession);

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
            Phiếu kiểm kê theo sơ đồ kho — {zoneMeta.label}
          </h2>
          <p className="text-xs text-[#64748b] mt-1">
            Đi kiểm từng vị trí theo thứ tự sơ đồ (dãy → khoang → tầng) · Kiểm đếm mù (Blind Count) kết hợp phân loại ABC.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#475569] font-mono-tabular">
          <span>
            Đợt: <b className="text-[#0f766e]">{sessions.length}</b>
          </span>
          <span aria-hidden="true" className="text-[#cbd5e1]">·</span>
          <span>
            Chờ đếm PDA: <b className="text-[#0f172a]">{pendingCount}</b>
          </span>
          <span aria-hidden="true" className="text-[#cbd5e1]">·</span>
          <span>
            Chênh lệch chờ duyệt:{' '}
            <b className={variancePendingCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'}>
              {variancePendingCount}
            </b>
          </span>
        </div>
      </div>

      {/* Warehouse Map KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-[#dbe3ec] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#e2e8f0]">
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Số vị trí kệ</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
            {mapStats.total}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Đang dùng</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
            {mapStats.occupiedRack}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Trống</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#475569] mt-1">
            {mapStats.empty}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Cận hạn</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              mapStats.expiring > 0 ? 'text-[#c2410c]' : 'text-[#15803d]'
            }`}
          >
            {mapStats.expiring}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Khóa</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              mapStats.locked > 0 ? 'text-[#b91c1c]' : 'text-[#475569]'
            }`}
          >
            {mapStats.locked}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">% lấp đầy</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
            {mapStats.fillRatio.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%
          </div>
        </div>
      </div>

      {/* Mode Selection + Session Creator + Preview */}
      <CycleCountSessionCreator
        countMode={countMode}
        onChangeMode={setCountMode}
        selectedAbcGroups={selectedAbcGroups}
        onToggleAbcGroup={toggleAbcGroup}
        onSelectAllAbc={() => setSelectedAbcGroups(['A', 'B', 'C'])}
        onClearAllAbc={() => setSelectedAbcGroups([])}
        abcResult={abcResult}
        inStockCount={inStockPallets.length}
        emptySlotCount={mapStats.empty}
        hasIncompleteFullSession={hasIncompleteFullSession}
        ccAuditor={ccAuditor}
        onChangeAuditor={setCcAuditor}
        skipUnfinishedPallets={skipUnfinishedPallets}
        onToggleSkipUnfinished={setSkipUnfinishedPallets}
        includeEmptySlots={includeEmptySlots}
        onToggleIncludeEmptySlots={setIncludeEmptySlots}
        targetSlots={targetSlots}
        targetOccupiedCount={targetOccupiedCount}
        targetEmptyCount={targetEmptyCount}
        modeMatchingOccupiedCount={modeMatchingOccupiedCount}
        skippedUnfinishedCount={skippedUnfinishedCount}
        excludedStats={excludedStats}
        isCreateDisabled={isCreateDisabled}
        onCreateSession={handleCreateSession}
      />

      {/* Sessions Overview */}
      {sessions.length > 0 && (
        <CycleCountSessionList
          sessions={sessions}
          activeSessionFilter={filterSession}
          onSelectSession={(sid) =>
            setFilterSession((prev) => (prev === sid ? 'all' : sid))
          }
          onCloseUnfinishedInSession={handleCloseUnfinishedInSession}
        />
      )}

      {/* Slot-Map Count Sheet Table & Filters */}
      <CycleCountTaskTable
        sessions={sessions}
        activeSession={activeSession}
        tasks={filteredTasks}
        totalTaskCount={cycleCounts.length}
        palletById={palletById}
        filterSession={filterSession}
        filterAbc={filterAbc}
        filterStatus={filterStatus}
        onChangeFilterSession={setFilterSession}
        onChangeFilterAbc={setFilterAbc}
        onChangeFilterStatus={setFilterStatus}
        ccCountInputs={ccCountInputs}
        onChangeCountInput={(taskId, val) =>
          setCcCountInputs((prev) => ({ ...prev, [taskId]: val }))
        }
        onSubmitBlindCount={handleSubmitBlindCount}
        onConfirmEmptySlot={handleConfirmEmptySlot}
        onUpdateCycleCount={onUpdateCycleCount}
        onLocateIn3D={onLocateIn3D}
      />
    </div>
  );
};

interface SessionCreatorProps {
  countMode: 'cycle' | 'full';
  onChangeMode: (m: 'cycle' | 'full') => void;
  selectedAbcGroups: AbcClass[];
  onToggleAbcGroup: (cls: AbcClass) => void;
  onSelectAllAbc: () => void;
  onClearAllAbc: () => void;
  abcResult: ReturnType<typeof computeAbcClassification>;
  inStockCount: number;
  emptySlotCount: number;
  hasIncompleteFullSession: boolean;
  ccAuditor: string;
  onChangeAuditor: (v: string) => void;
  skipUnfinishedPallets: boolean;
  onToggleSkipUnfinished: (v: boolean) => void;
  includeEmptySlots: boolean;
  onToggleIncludeEmptySlots: (v: boolean) => void;
  targetSlots: WarehouseSlotEntry[];
  targetOccupiedCount: number;
  targetEmptyCount: number;
  modeMatchingOccupiedCount: number;
  skippedUnfinishedCount: number;
  excludedStats: { pendingPutaway: number; staged: number; out: number };
  isCreateDisabled: boolean;
  onCreateSession: () => void;
}

const CycleCountSessionCreator: React.FC<SessionCreatorProps> = ({
  countMode,
  onChangeMode,
  selectedAbcGroups,
  onToggleAbcGroup,
  onSelectAllAbc,
  onClearAllAbc,
  abcResult,
  inStockCount,
  emptySlotCount,
  hasIncompleteFullSession,
  ccAuditor,
  onChangeAuditor,
  skipUnfinishedPallets,
  onToggleSkipUnfinished,
  includeEmptySlots,
  onToggleIncludeEmptySlots,
  targetSlots,
  targetOccupiedCount,
  targetEmptyCount,
  modeMatchingOccupiedCount,
  skippedUnfinishedCount,
  excludedStats,
  isCreateDisabled,
  onCreateSession,
}) => {
  return (
    <div className="bg-white border border-[#dbe3ec] rounded-xl p-5 space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => onChangeMode('cycle')}
          className={`text-left p-4 border rounded-lg transition-colors cursor-pointer ${
            countMode === 'cycle'
              ? 'border-[#0f766e] bg-[#f0fdfa]'
              : 'border-[#dbe3ec] bg-[#f8fafc] hover:border-[#94a3b8]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#0f172a]">
              Kiểm kê luân phiên (Cycle Count)
            </span>
            <span className="text-[11px] font-semibold text-[#0f766e]">
              Kho vận hành bình thường
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Lập phiếu theo các vị trí có pallet thuộc nhóm ABC đã chọn. Tần suất chuẩn: A 1 lần/tháng · B 1 lần/quý · C 1 lần/6 tháng.
          </p>
        </button>

        <button
          type="button"
          onClick={() => onChangeMode('full')}
          className={`text-left p-4 border rounded-lg transition-colors cursor-pointer ${
            countMode === 'full'
              ? 'border-[#0f766e] bg-[#f0fdfa]'
              : 'border-[#dbe3ec] bg-[#f8fafc] hover:border-[#94a3b8]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#0f172a]">
              Kiểm kê toàn bộ (Full Count)
            </span>
            <span className="text-[11px] font-semibold text-[#b45309]">
              Đóng băng nhập / xuất
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Kiểm 100% vị trí có hàng ({inStockCount} pallet) theo sơ đồ kho, tùy chọn xác nhận luôn {emptySlotCount} ô trống.
          </p>
        </button>
      </div>

      {countMode === 'cycle' ? (
        <div className="space-y-2.5 pt-2 border-t border-[#e2e8f0]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[#334155]">
              Chọn nhóm ABC cần kiểm kê trong đợt này
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSelectAllAbc}
                className="text-[11px] font-medium text-[#0f766e] hover:underline cursor-pointer"
              >
                Chọn tất cả
              </button>
              <span className="text-[#cbd5e1]" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onClearAllAbc}
                className="text-[11px] font-medium text-[#64748b] hover:text-[#0f172a] hover:underline cursor-pointer"
              >
                Bỏ chọn tất cả
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(['A', 'B', 'C'] as AbcClass[]).map((cls) => {
              const stat = abcResult.summary[cls];
              const active = selectedAbcGroups.includes(cls);
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => onToggleAbcGroup(cls)}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 border text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0f766e] bg-[#f0fdfa]'
                      : 'border-[#cbd5e1] bg-[#f8fafc] hover:bg-white'
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block px-2 py-0.5 text-[11px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                      >
                        Nhóm {cls}
                      </span>
                      <span className="text-xs text-[#475569]">
                        {ABC_CADENCE_LABEL[cls]}
                      </span>
                    </div>
                    <div className="text-xs font-mono-tabular text-[#0f172a] mt-1">
                      {stat.count} vị trí · {stat.valuePct.toFixed(1)}% giá trị
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      active ? 'text-[#0f766e]' : 'text-[#94a3b8]'
                    }`}
                  >
                    {active ? 'Đã chọn' : 'Chọn'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-3 pt-2 border-t border-[#e2e8f0]">
          <div className="bg-[#fffbeb] border border-[#fde68a] px-4 py-3 flex items-start gap-2.5 text-xs text-[#92400e]">
            <AlertTriangle className="w-4 h-4 text-[#d97706] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">
                Cảnh báo đóng băng kho trong thời gian kiểm kê toàn bộ
              </div>
              <p>
                Vui lòng tạm dừng tiếp nhận ASN và xuất kho (Đơn xuất) cho tới khi toàn bộ phiếu Full Count được kiểm đếm hoàn tất.
              </p>
              {hasIncompleteFullSession && (
                <p className="font-semibold text-[#b91c1c]">
                  Hiện đang có đợt kiểm kê toàn bộ chưa hoàn tất — không thể tạo thêm đợt mới cho tới khi đếm xong.
                </p>
              )}
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={includeEmptySlots}
              onChange={(e) => onToggleIncludeEmptySlots(e.target.checked)}
              className="accent-[#0f766e]"
            />
            <span>Kiểm luôn vị trí trống (xác nhận sơ đồ — {emptySlotCount} ô trống)</span>
          </label>
        </div>
      )}

      {/* Shared Creation Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-[#e2e8f0]">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#475569] whitespace-nowrap">
              NV kiểm kê
            </label>
            <input
              type="text"
              value={ccAuditor}
              onChange={(e) => onChangeAuditor(e.target.value)}
              placeholder="Nhân viên kiểm kê"
              className="bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none px-2.5 py-1.5 text-xs text-[#0f172a] w-44"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={skipUnfinishedPallets}
              onChange={(e) => onToggleSkipUnfinished(e.target.checked)}
              className="accent-[#0f766e]"
            />
            <span>Bỏ qua pallet đang có nhiệm vụ chưa xong</span>
          </label>
        </div>

        <button
          type="button"
          disabled={isCreateDisabled}
          onClick={onCreateSession}
          className={`px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
            isCreateDisabled
              ? 'bg-[#cbd5e1] text-[#64748b] cursor-not-allowed'
              : 'bg-[#0f766e] hover:bg-[#0d9488] text-white cursor-pointer'
          }`}
        >
          <ClipboardCheck className="w-3.5 h-3.5" />
          {countMode === 'cycle'
            ? `Lập lịch kiểm kê luân phiên (${targetSlots.length} vị trí)`
            : `Tạo đợt kiểm kê toàn bộ (${targetSlots.length} vị trí)`}
        </button>
      </div>

      {/* Preview Table */}
      <div className="pt-3 border-t border-[#e2e8f0] space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-xs font-semibold text-[#0f172a]">
            Xem trước phiếu:{' '}
            <span className="font-mono-tabular text-[#0f766e]">
              {targetSlots.length} vị trí · {targetOccupiedCount} có hàng · {targetEmptyCount} trống
            </span>
          </div>
          <div className="text-[11px] text-[#64748b]">
            Tồn sổ sách chỉ hiện ở khâu lập kế hoạch; NV đếm mù trên PDA không thấy số này.
          </div>
        </div>

        {targetSlots.length === 0 ? (
          <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-4 py-3 text-xs text-[#64748b]">
            {countMode === 'cycle' && selectedAbcGroups.length === 0
              ? 'Không có vị trí nào thoả nhóm đã chọn (chưa chọn nhóm A, B hoặc C).'
              : skipUnfinishedPallets && modeMatchingOccupiedCount > 0
              ? 'Tất cả pallet đang có nhiệm vụ kiểm chưa xong (tắt tùy chọn bỏ qua nếu muốn tạo lại).'
              : 'Không có vị trí nào thoả điều kiện kiểm kê hiện tại.'}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-60 overflow-y-auto border border-[#dbe3ec]">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                <tr>
                  <th className="py-2 px-3">Mã vị trí</th>
                  <th className="py-2 px-3">Trạng thái</th>
                  <th className="py-2 px-3">SKU · Tên hàng</th>
                  <th className="py-2 px-3">HSD</th>
                  <th className="py-2 px-3 text-right">Tồn sổ sách</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e2e8f0]">
                {targetSlots.map((entry) => {
                  const stateMeta = SLOT_STATE_META[entry.slotState];
                  const p = entry.pallet;
                  return (
                    <tr key={entry.key} className="hover:bg-[#f8fafc]">
                      <td className="py-1.5 px-3 font-mono-tabular font-semibold text-[#0f766e] whitespace-nowrap">
                        {entry.locationCode}
                      </td>
                      <td className="py-1.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium ${stateMeta.cls}`}
                        >
                          {stateMeta.label}
                        </span>
                      </td>
                      <td className="py-1.5 px-3 text-[#0f172a]">
                        {p ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {p.skuCode && (
                              <span className="font-mono-tabular text-[11px] text-[#64748b]">
                                {p.skuCode} ·
                              </span>
                            )}
                            <span>{p.name}</span>
                            {entry.abcClass && (
                              <span
                                className={`inline-block px-1.5 py-0 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[entry.abcClass]}`}
                              >
                                {entry.abcClass}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#64748b]">Ô trống — chờ xác nhận sơ đồ</span>
                        )}
                      </td>
                      <td className="py-1.5 px-3 font-mono-tabular text-[#475569] whitespace-nowrap">
                        {p?.expiry ? fmtDate(p.expiry) : '—'}
                      </td>
                      <td className="py-1.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#0f172a]">
                        {p ? `${p.qty} ${p.unit}` : '0'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="text-[11px] text-[#64748b] font-mono-tabular">
          Đang loại trừ khỏi đợt: {excludedStats.pendingPutaway} pallet chờ putaway chưa lên kệ ·{' '}
          {excludedStats.staged} pallet đang chờ giao (bãi xuất) ·{' '}
          {excludedStats.out} pallet đã xuất kho
          {skipUnfinishedPallets && skippedUnfinishedCount > 0
            ? ` · ${skippedUnfinishedCount} pallet bỏ qua do đang có nhiệm vụ chưa xong`
            : ''}
        </div>
      </div>
    </div>
  );
};

interface SessionListProps {
  sessions: CountSessionSummary[];
  activeSessionFilter: string;
  onSelectSession: (sessionId: string) => void;
  onCloseUnfinishedInSession: (sessionId: string) => void;
}

const CycleCountSessionList: React.FC<SessionListProps> = ({
  sessions,
  activeSessionFilter,
  onSelectSession,
  onCloseUnfinishedInSession,
}) => {
  const [confirmCloseSessionId, setConfirmCloseSessionId] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[#0f172a]">
          Các đợt kiểm kê ({sessions.length})
        </h3>
        {activeSessionFilter !== 'all' && (
          <button
            type="button"
            onClick={() => onSelectSession(activeSessionFilter)}
            className="text-xs text-[#0f766e] hover:underline cursor-pointer"
          >
            Xem tất cả đợt
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {sessions.map((s) => {
          const isActive = activeSessionFilter === s.sessionId;
          const isConfirmingClose = confirmCloseSessionId === s.sessionId;
          const activeTotal = s.total - s.cancelledCount;
          return (
            <div
              key={s.sessionId}
              className={`bg-white border rounded-xl p-4 space-y-3 transition-colors ${
                isActive ? 'border-[#0f766e] bg-[#f0fdfa]/40' : 'border-[#dbe3ec]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 ${
                    s.countMode === 'full'
                      ? 'bg-[#fef3c7] text-[#b45309]'
                      : 'bg-[#ccfbf1] text-[#0f766e]'
                  }`}
                >
                  {s.countMode === 'full' ? 'TOÀN BỘ' : 'LUÂN PHIÊN'}
                </span>
                <div className="flex items-center gap-1">
                  {s.abcClasses.map((cls) => (
                    <span
                      key={cls}
                      className={`px-1.5 py-0.5 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                    >
                      {cls}
                    </span>
                  ))}
                </div>
              </div>

              <div className="text-xs text-[#475569] space-y-0.5">
                <div className="font-mono-tabular text-[#0f172a] font-medium">
                  {s.createdAt}
                </div>
                <div>NV kiểm kê: {s.auditor}</div>
                <div className="font-mono-tabular text-[11px] text-[#64748b]">
                  {s.total} vị trí · {s.occupiedCount} có hàng · {s.emptyCount} trống
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-mono-tabular">
                  <span className="text-[#475569]">
                    Tiến độ: {s.done}/{activeTotal}
                    {s.cancelledCount > 0 ? ` (Đã đóng: ${s.cancelledCount})` : ''}
                  </span>
                  <span className="font-semibold text-[#0f766e]">{s.pct}%</span>
                </div>
                <div className="w-full h-1.5 bg-[#e2e8f0] overflow-hidden">
                  <div
                    className="h-full bg-[#0f766e] transition-all"
                    style={{ width: `${s.pct}%` }}
                  />
                </div>
              </div>

              {s.isCompleted && (
                <div className="bg-[#f8fafc] border border-[#e2e8f0] p-2.5 text-[11px] space-y-1 font-mono-tabular">
                  <div className="font-semibold text-[#0f766e] font-sans flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Tổng kết đối chiếu
                  </div>
                  <div className="text-[#334155]">
                    Khớp: <b className="text-[#15803d]">{s.matchCount}</b> · Lệch:{' '}
                    <b className={s.varianceCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'}>
                      {s.varianceCount}
                    </b>
                  </div>
                  <div className="text-[#475569]">
                    Sổ sách: <b className="text-[#0f172a]">{s.totalBookQty}</b> · Thực tế:{' '}
                    <b className="text-[#0f172a]">{s.totalCountedQty}</b>
                  </div>
                  <div className="text-[#475569]">
                    Chênh lệch giá trị:{' '}
                    <b
                      className={
                        s.varianceValue === 0 ? 'text-[#15803d]' : 'text-[#b45309]'
                      }
                    >
                      {s.varianceValue > 0 ? `+${fmtVND(s.varianceValue)}` : fmtVND(s.varianceValue)}
                    </b>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <div className="font-mono-tabular text-[#475569]">
                  Khớp: <b className="text-[#15803d]">{s.matchCount}</b> · Lệch:{' '}
                  <b className="text-[#b45309]">{s.varianceCount}</b>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectSession(s.sessionId)}
                  className={`px-2.5 py-1 text-[11px] font-semibold border cursor-pointer ${
                    isActive
                      ? 'bg-[#0f766e] text-white border-[#0f766e]'
                      : 'bg-[#f8fafc] text-[#0f766e] border-[#cbd5e1] hover:border-[#0f766e]'
                  }`}
                >
                  {isActive ? 'Đang lọc đợt này' : 'Mở phiếu kiểm'}
                </button>
              </div>

              {s.unfinishedCount > 0 && (
                <div className="pt-2 border-t border-[#e2e8f0] flex flex-wrap items-center justify-between gap-2">
                  {!isConfirmingClose ? (
                    <button
                      type="button"
                      onClick={() => setConfirmCloseSessionId(s.sessionId)}
                      className="text-[11px] font-medium text-[#b45309] hover:text-[#92400e] hover:underline cursor-pointer"
                    >
                      Đóng các nhiệm vụ chưa xong ({s.unfinishedCount})
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-[#475569]">
                        Đóng {s.unfinishedCount} nhiệm vụ chưa xong?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          onCloseUnfinishedInSession(s.sessionId);
                          setConfirmCloseSessionId(null);
                        }}
                        className="bg-[#b45309] hover:bg-[#92400e] text-white font-semibold px-2 py-0.5 cursor-pointer"
                      >
                        Xác nhận
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmCloseSessionId(null)}
                        className="border border-[#cbd5e1] bg-[#f8fafc] text-[#334155] px-2 py-0.5 cursor-pointer"
                      >
                        Hủy
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface TaskTableProps {
  sessions: CountSessionSummary[];
  activeSession: CountSessionSummary | null;
  tasks: CycleCountTask[];
  totalTaskCount: number;
  palletById: Map<string, PalletRecord>;
  filterSession: string;
  filterAbc: 'all' | AbcClass;
  filterStatus: 'all' | CycleCountTask['status'];
  onChangeFilterSession: (val: string) => void;
  onChangeFilterAbc: (val: 'all' | AbcClass) => void;
  onChangeFilterStatus: (val: 'all' | CycleCountTask['status']) => void;
  ccCountInputs: Record<string, string>;
  onChangeCountInput: (taskId: string, val: string) => void;
  onSubmitBlindCount: (task: CycleCountTask) => void;
  onConfirmEmptySlot: (task: CycleCountTask) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onLocateIn3D: (palletId: string) => void;
}

const CycleCountTaskTable: React.FC<TaskTableProps> = ({
  sessions,
  activeSession,
  tasks,
  totalTaskCount,
  palletById,
  filterSession,
  filterAbc,
  filterStatus,
  onChangeFilterSession,
  onChangeFilterAbc,
  onChangeFilterStatus,
  ccCountInputs,
  onChangeCountInput,
  onSubmitBlindCount,
  onConfirmEmptySlot,
  onUpdateCycleCount,
  onLocateIn3D,
}) => {
  const hasFilters =
    filterSession !== 'all' || filterAbc !== 'all' || filterStatus !== 'all';

  return (
    <div className="bg-white border border-[#dbe3ec] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0f766e]">
            Phiếu kiểm kê chi tiết theo vị trí ({tasks.length}/{totalTaskCount})
          </h3>
          <p className="text-xs text-[#64748b] mt-0.5">
            Tồn hệ thống luôn ẩn khi nhiệm vụ ở trạng thái chờ đếm PDA.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterSession}
            onChange={(e) => onChangeFilterSession(e.target.value)}
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả đợt kiểm kê</option>
            {sessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.countMode === 'full' ? 'Toàn bộ' : 'Luân phiên'} · {s.createdAt} ({s.total} vị trí)
              </option>
            ))}
          </select>

          <select
            value={filterAbc}
            onChange={(e) => onChangeFilterAbc(e.target.value as 'all' | AbcClass)}
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả nhóm ABC</option>
            <option value="A">Nhóm A</option>
            <option value="B">Nhóm B</option>
            <option value="C">Nhóm C</option>
          </select>

          <select
            value={filterStatus}
            onChange={(e) =>
              onChangeFilterStatus(e.target.value as 'all' | CycleCountTask['status'])
            }
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả trạng thái</option>
            <option value="pending">Chờ đếm PDA</option>
            <option value="counted_match">Khớp sổ sách</option>
            <option value="variance_pending">Chênh lệch chờ duyệt</option>
            <option value="approved">Đã phê duyệt điều chỉnh</option>
            <option value="cancelled">Đã đóng</option>
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                onChangeFilterSession('all');
                onChangeFilterAbc('all');
                onChangeFilterStatus('all');
              }}
              className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#334155] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Xóa lọc
            </button>
          )}
        </div>
      </div>

      {/* Active Sheet Header */}
      {activeSession && (
        <div className="bg-[#f8fafc] border border-[#dbe3ec] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-0.5">
            <div className="font-semibold text-[#0f172a]">
              Đầu phiếu đợt{' '}
              {activeSession.countMode === 'full' ? 'Kiểm kê toàn bộ' : 'Kiểm kê luân phiên ABC'}
            </div>
            <div className="text-[#475569] font-mono-tabular">
              NV kiểm kê: <span className="font-sans text-[#0f172a] font-medium">{activeSession.auditor}</span>
              {' · '}
              {activeSession.createdAt}
              {' · '}
              <b className="text-[#0f766e]">
                {activeSession.total} vị trí · {activeSession.occupiedCount} có hàng · {activeSession.emptyCount} trống
              </b>
            </div>
          </div>

          {activeSession.isCompleted && (
            <div className="font-mono-tabular text-[#334155] text-right">
              <div>
                Khớp: <b className="text-[#15803d]">{activeSession.matchCount}</b> · Lệch:{' '}
                <b className={activeSession.varianceCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'}>
                  {activeSession.varianceCount}
                </b>
                {' · '}
                Sổ sách: <b>{activeSession.totalBookQty}</b> vs Thực tế: <b>{activeSession.totalCountedQty}</b>
              </div>
              <div>
                Giá trị chênh lệch:{' '}
                <b className={activeSession.varianceValue === 0 ? 'text-[#15803d]' : 'text-[#b45309]'}>
                  {activeSession.varianceValue > 0
                    ? `+${fmtVND(activeSession.varianceValue)}`
                    : fmtVND(activeSession.varianceValue)}
                </b>
              </div>
            </div>
          )}
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] p-8 text-center space-y-2">
          <div className="text-xs font-medium text-[#334155]">
            Không có nhiệm vụ kiểm kê nào thỏa điều kiện lọc hiện tại.
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                onChangeFilterSession('all');
                onChangeFilterAbc('all');
                onChangeFilterStatus('all');
              }}
              className="text-xs text-[#0f766e] font-semibold hover:underline cursor-pointer"
            >
              Hiển thị tất cả nhiệm vụ
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto border border-[#dbe3ec]">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                <th className="py-2.5 px-3">Mã vị trí</th>
                <th className="py-2.5 px-3">Trạng thái</th>
                <th className="py-2.5 px-3">SKU · Tên hàng</th>
                <th className="py-2.5 px-3">HSD</th>
                <th className="py-2.5 px-3 text-right">Tồn hệ thống</th>
                <th className="py-2.5 px-3 text-right">Đếm thực tế (PDA)</th>
                <th className="py-2.5 px-3">Chênh lệch</th>
                <th className="py-2.5 px-3">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e2e8f0]">
              {tasks.map((cc) => {
                const isPending = cc.status === 'pending';
                const emptySlot = isEmptySlotTask(cc);
                const legacy = isLegacyTask(cc);
                const pallet = cc.palletId ? palletById.get(cc.palletId) : undefined;
                const slotState: SlotState = emptySlot
                  ? 'empty'
                  : computeSlotState(pallet);
                const stateMeta = emptySlot
                  ? SLOT_STATE_META.empty
                  : pallet
                  ? SLOT_STATE_META[slotState]
                  : SLOT_STATE_META.in_use;
                const diff =
                  cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;
                const cls: AbcClass | undefined = emptySlot
                  ? undefined
                  : cc.abcClass || 'C';
                const expiryState = pallet ? palletStatus(pallet).expiryState : 'none';

                return (
                  <tr key={cc.id} className="hover:bg-[#0f766e]/[0.04]">
                    <td className="py-2.5 px-3 font-mono-tabular text-[#0f766e] font-semibold whitespace-nowrap">
                      {cc.locationCode}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium ${stateMeta.cls}`}
                        >
                          {stateMeta.label}
                        </span>
                        {legacy && (
                          <span className="text-[10px] font-medium text-[#64748b] bg-[#f1f5f9] px-1.5 py-0.5">
                            cũ
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      {emptySlot ? (
                        <span className="text-[#64748b]">Vị trí trống trên sơ đồ</span>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {pallet?.skuCode && (
                              <span className="font-mono-tabular text-[11px] text-[#64748b]">
                                {pallet.skuCode} ·
                              </span>
                            )}
                            <span className="text-[#0f172a] font-medium">
                              {cc.itemName}
                            </span>
                            {cls && (
                              <span
                                className={`inline-block px-1.5 py-0 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                              >
                                {cls}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#64748b]">
                            {cc.palletCode}
                            {cc.lpnCode && cc.lpnCode !== cc.palletCode
                              ? ` · ${cc.lpnCode}`
                              : ''}
                            {cc.lotNumber && cc.lotNumber !== '—'
                              ? ` · Lô ${cc.lotNumber}`
                              : ''}
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      {pallet?.expiry ? (
                        <span
                          className={
                            expiryState === 'expired'
                              ? 'text-[#b91c1c] font-semibold'
                              : expiryState === 'expiring'
                              ? 'text-[#c2410c] font-semibold'
                              : 'text-[#475569]'
                          }
                        >
                          {fmtDate(pallet.expiry)}
                          {expiryState === 'expired' ? ' (Hết hạn)' : ''}
                        </span>
                      ) : (
                        <span className="text-[#94a3b8]">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {isPending && !emptySlot ? (
                        <span className="text-[#64748b] inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" /> Ẩn (Blind)
                        </span>
                      ) : (
                        cc.bookQty
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {isPending ? (
                        emptySlot ? (
                          <button
                            type="button"
                            onClick={() => onConfirmEmptySlot(cc)}
                            className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                          >
                            Xác nhận trống
                          </button>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            value={ccCountInputs[cc.id] ?? ''}
                            onChange={(e) => onChangeCountInput(cc.id, e.target.value)}
                            placeholder="Nhập SL..."
                            className="w-20 bg-[#f8fafc] border border-[#cbd5e1] px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
                          />
                        )
                      ) : cc.countedQty !== null ? (
                        cc.countedQty
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      {cc.status === 'pending' && (
                        <span className="text-[#64748b]">Chờ đếm PDA</span>
                      )}
                      {cc.status === 'counted_match' && (
                        <span className="text-[#15803d]">
                          {emptySlot ? 'Khớp (Trống)' : 'Khớp (0)'}
                        </span>
                      )}
                      {cc.status === 'variance_pending' && (
                        <span className="text-[#b45309]">
                          Lệch {diff! > 0 ? `+${diff}` : diff}
                        </span>
                      )}
                      {cc.status === 'approved' && (
                        <span className="text-[#0284c7]">
                          Đã duyệt ({diff! > 0 ? `+${diff}` : diff})
                        </span>
                      )}
                      {cc.status === 'cancelled' && (
                        <span className="inline-block bg-[#f1f5f9] text-[#475569] px-2 py-0.5 text-[11px]">
                          Đã đóng / Huỷ
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!emptySlot && cc.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => onSubmitBlindCount(cc)}
                            className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                          >
                            Gửi kết quả PDA
                          </button>
                        )}
                        {!emptySlot &&
                          cc.palletId &&
                          cc.status === 'variance_pending' && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateCycleCount(
                                  { ...cc, status: 'approved' },
                                  cc.countedQty ?? undefined
                                )
                              }
                              className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                            >
                              Phê duyệt điều chỉnh
                            </button>
                          )}
                        {cc.palletId ? (
                          <button
                            type="button"
                            onClick={() => onLocateIn3D(cc.palletId)}
                            className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#334155] px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            title="Định vị trên Kho 3D"
                          >
                            <MapPin className="w-3 h-3 text-[#0f766e]" />
                            3D
                          </button>
                        ) : (
                          <span className="text-[#94a3b8] text-[11px]">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
