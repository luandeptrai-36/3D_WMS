import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AbcClass,
  CycleCountTask,
  PalletRecord,
  WarehouseLayout,
  WarehouseZoneId,
  ZoneStore,
} from '../types/warehouse';
import {
  WAREHOUSE_ZONES,
  computeAbcClassification,
  fmtDate,
  fmtVND,
  locLabel,
  nowLocalISO,
  palletStatus,
  rclToSlotIndex,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Lock,
  MapPin,
  RotateCcw,
  Search,
} from 'lucide-react';

interface CycleCountTabProps {
  zones: Record<WarehouseZoneId, ZoneStore>;
  layoutsByZone: Record<WarehouseZoneId, WarehouseLayout>;
  slotAssignmentsByZone: Record<WarehouseZoneId, Map<string, number>>;
  currentZoneId: WarehouseZoneId;
  onAddCycleCountBatch: (
    tasks: CycleCountTask[],
    targetZoneId: WarehouseZoneId
  ) => void;
  onUpdateCycleCount: (
    task: CycleCountTask,
    adjustedQty?: number,
    targetZoneId?: WarehouseZoneId
  ) => void;
  onLocateIn3D: (palletId: string, targetZoneId?: WarehouseZoneId) => void;
}

type SlotState =
  | 'in_use'
  | 'empty'
  | 'expiring'
  | 'locked'
  | 'pending_inbound'
  | 'staged_outbound'
  | 'qc_hold';

interface WarehouseSlotEntry {
  key: string;
  zoneId: WarehouseZoneId;
  slotIndex?: number;
  locationCode: string;
  pallet?: PalletRecord;
  abcClass?: AbcClass;
  slotState: SlotState;
  statusLabel: string;
  isRackSlot: boolean;
  isPendingWorkflow: boolean;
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

const SLOT_STATE_CLS: Record<SlotState, string> = {
  in_use: 'bg-[#ccfbf1] text-[#0f766e]',
  empty: 'bg-[#f1f5f9] text-[#475569]',
  expiring: 'bg-[#ffedd5] text-[#c2410c]',
  locked: 'bg-[#fee2e2] text-[#b91c1c]',
  pending_inbound: 'bg-[#e0f2fe] text-[#075985]',
  staged_outbound: 'bg-[#fef3c7] text-[#b45309]',
  qc_hold: 'bg-[#fee2e2] text-[#b91c1c]',
};

const ABC_CADENCE_LABEL: Record<AbcClass, string> = {
  A: '1 lần / tháng',
  B: '1 lần / quý',
  C: '1 lần / 6 tháng',
};

const ABC_ORDER: Record<AbcClass, number> = { A: 0, B: 1, C: 2 };

function getPalletSlotMeta(
  pallet: PalletRecord,
  isPlacedOnRack: boolean
): { slotState: SlotState; statusLabel: string; isPendingWorkflow: boolean } {
  if (pallet.staged) {
    return {
      slotState: 'staged_outbound',
      statusLabel: pallet.staged.doCode
        ? `Chờ giao · ${pallet.staged.doCode}`
        : 'Chờ giao',
      isPendingWorkflow: true,
    };
  }
  if (pallet.qcStatus === 'quarantine' || pallet.qcStatus === 'locked') {
    return {
      slotState: 'qc_hold',
      statusLabel: 'Biệt trữ QC',
      isPendingWorkflow: true,
    };
  }
  if (pallet.putAwayVerified === false) {
    return {
      slotState: 'pending_inbound',
      statusLabel: 'Chờ nhập kho',
      isPendingWorkflow: true,
    };
  }
  if (pallet.slotLocked && isPlacedOnRack) {
    return {
      slotState: 'locked',
      statusLabel: 'Khóa',
      isPendingWorkflow: false,
    };
  }
  const st = palletStatus(pallet);
  if (st.expiryState === 'expiring' || st.expiryState === 'expired') {
    return {
      slotState: 'expiring',
      statusLabel: 'Cận hạn',
      isPendingWorkflow: false,
    };
  }
  return {
    slotState: 'in_use',
    statusLabel: 'Đang dùng',
    isPendingWorkflow: false,
  };
}

function isEmptySlotTask(cc: CycleCountTask): boolean {
  return !cc.palletId && Boolean(cc.isSlot);
}

function isLegacyTask(cc: CycleCountTask): boolean {
  return typeof cc.slotIndex !== 'number' && !cc.isSlot;
}

function formatAuditorDisplay(auditor?: string): string {
  const trimmed = (auditor || '').trim();
  return trimmed || '—';
}

function buildZoneSlotEntries(
  zId: WarehouseZoneId,
  zStore: ZoneStore,
  zLayout: WarehouseLayout,
  zAssigns: Map<string, number>,
  abcResult: ReturnType<typeof computeAbcClassification>
): {
  entries: WarehouseSlotEntry[];
  rackTotal: number;
  occupiedRack: number;
  emptyRack: number;
  expiringRack: number;
  lockedRack: number;
  pendingWorkflowCount: number;
  outCount: number;
} {
  const slotToPallet = new Map<number, PalletRecord>();
  const placedIds = new Set<string>();
  const activePallets = zStore.pallets.filter((p) => !palletStatus(p).out);
  const outCount = zStore.pallets.length - activePallets.length;

  for (const p of activePallets) {
    if (p.staged || p.putAwayVerified === false) continue;
    const sIdx = zAssigns.get(p.id);
    if (
      typeof sIdx === 'number' &&
      sIdx >= 0 &&
      sIdx < zLayout.total &&
      !slotToPallet.has(sIdx)
    ) {
      slotToPallet.set(sIdx, p);
      placedIds.add(p.id);
    }
  }

  const getAbc = (p: PalletRecord): AbcClass =>
    abcResult.classMap.get(p.id) || p.abcClass || 'C';

  const entries: WarehouseSlotEntry[] = [];
  let occupiedRack = 0;
  let emptyRack = 0;
  let expiringRack = 0;
  let lockedRack = 0;
  let pendingWorkflowCount = 0;

  for (let row = 0; row < zLayout.numRows; row++) {
    for (let col = 0; col < zLayout.perRow; col++) {
      for (let lvl = 0; lvl < zLayout.levels; lvl++) {
        const sIdx = rclToSlotIndex(row, col, lvl, zLayout);
        const pallet = slotToPallet.get(sIdx);
        if (!pallet) {
          emptyRack += 1;
          entries.push({
            key: `${zId}_slot_${sIdx}`,
            zoneId: zId,
            slotIndex: sIdx,
            locationCode: locLabel(row, col, lvl, zId),
            slotState: 'empty',
            statusLabel: 'Trống',
            isRackSlot: true,
            isPendingWorkflow: false,
          });
        } else {
          occupiedRack += 1;
          const meta = getPalletSlotMeta(pallet, true);
          if (meta.slotState === 'locked') lockedRack += 1;
          else if (meta.slotState === 'expiring') expiringRack += 1;
          if (meta.isPendingWorkflow) pendingWorkflowCount += 1;
          entries.push({
            key: `${zId}_slot_${sIdx}`,
            zoneId: zId,
            slotIndex: sIdx,
            locationCode: locLabel(row, col, lvl, zId),
            pallet,
            abcClass: getAbc(pallet),
            slotState: meta.slotState,
            statusLabel: meta.statusLabel,
            isRackSlot: true,
            isPendingWorkflow: meta.isPendingWorkflow,
          });
        }
      }
    }
  }

  // Non-rack active pallets: unslotted in-stock, pending inbound, staged outbound
  const nonRackActive = activePallets.filter((p) => !placedIds.has(p.id));
  const pendingInboundList: PalletRecord[] = [];
  const stagedOutboundList: PalletRecord[] = [];
  const unslottedList: PalletRecord[] = [];

  for (const p of nonRackActive) {
    if (p.staged) {
      stagedOutboundList.push(p);
    } else if (p.putAwayVerified === false) {
      pendingInboundList.push(p);
    } else {
      unslottedList.push(p);
    }
  }

  for (const p of unslottedList) {
    const meta = getPalletSlotMeta(p, false);
    if (meta.isPendingWorkflow) pendingWorkflowCount += 1;
    entries.push({
      key: `${zId}_unslotted_${p.id}`,
      zoneId: zId,
      locationCode: 'Ngoài kệ',
      pallet: p,
      abcClass: getAbc(p),
      slotState: meta.slotState,
      statusLabel: meta.statusLabel,
      isRackSlot: false,
      isPendingWorkflow: meta.isPendingWorkflow,
    });
  }

  for (const p of pendingInboundList) {
    const meta = getPalletSlotMeta(p, false);
    if (meta.isPendingWorkflow) pendingWorkflowCount += 1;
    entries.push({
      key: `${zId}_pending_${p.id}`,
      zoneId: zId,
      locationCode: 'Khu soạn hàng (chưa lên kệ)',
      pallet: p,
      abcClass: getAbc(p),
      slotState: meta.slotState,
      statusLabel: meta.statusLabel,
      isRackSlot: false,
      isPendingWorkflow: meta.isPendingWorkflow,
    });
  }

  for (const p of stagedOutboundList) {
    const meta = getPalletSlotMeta(p, false);
    if (meta.isPendingWorkflow) pendingWorkflowCount += 1;
    entries.push({
      key: `${zId}_staged_${p.id}`,
      zoneId: zId,
      locationCode: 'Bãi xuất (chờ giao)',
      pallet: p,
      abcClass: getAbc(p),
      slotState: meta.slotState,
      statusLabel: meta.statusLabel,
      isRackSlot: false,
      isPendingWorkflow: meta.isPendingWorkflow,
    });
  }

  return {
    entries,
    rackTotal: zLayout.total,
    occupiedRack,
    emptyRack,
    expiringRack,
    lockedRack,
    pendingWorkflowCount,
    outCount,
  };
}

export const CycleCountTab: React.FC<CycleCountTabProps> = ({
  zones,
  layoutsByZone,
  slotAssignmentsByZone,
  currentZoneId,
  onAddCycleCountBatch,
  onUpdateCycleCount,
  onLocateIn3D,
}) => {
  const zoneId = currentZoneId;
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const currentZone = zones[zoneId];
  const pallets = currentZone.pallets;
  const cycleCounts = currentZone.cycleCounts;
  const layout = layoutsByZone[zoneId];
  const slotAssignments = slotAssignmentsByZone[zoneId];

  const [subTab, setSubTab] = useState<'batches' | 'history'>('batches');
  const [completionNotice, setCompletionNotice] = useState<string | null>(null);
  const [selectedHistorySessionId, setSelectedHistorySessionId] = useState<
    string | null
  >(null);
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  const [historyAuditorQuery, setHistoryAuditorQuery] = useState('');

  const taskTableRef = useRef<HTMLDivElement | null>(null);
  const prevOpenSessionIdsRef = useRef<Set<string> | null>(null);
  const prevZoneIdRef = useRef<WarehouseZoneId>(zoneId);

  const [countMode, setCountMode] = useState<'cycle' | 'full'>('cycle');
  const [selectedAbcGroups, setSelectedAbcGroups] = useState<AbcClass[]>([
    'A',
    'B',
    'C',
  ]);
  const [ccAuditor, setCcAuditor] = useState('');
  const [skipUnfinishedPallets, setSkipUnfinishedPallets] = useState(false);
  const [includeEmptySlots, setIncludeEmptySlots] = useState(false);
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>(
    {}
  );

  const [filterSession, setFilterSession] = useState<string>('all');
  const [filterAbc, setFilterAbc] = useState<'all' | AbcClass>('all');
  const [filterStatus, setFilterStatus] = useState<
    'all' | CycleCountTask['status']
  >('all');

  useEffect(() => {
    setFilterSession('all');
    setFilterAbc('all');
    setFilterStatus('all');
    setSelectedHistorySessionId(null);
    setHistoryDateFrom('');
    setHistoryDateTo('');
    setHistoryAuditorQuery('');
    setCompletionNotice(null);
  }, [zoneId]);

  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const palletsByIdByZone = useMemo(() => {
    const map: Record<WarehouseZoneId, Map<string, PalletRecord>> = {
      normal: new Map(),
      material: new Map(),
      cold: new Map(),
    };
    (['normal', 'material', 'cold'] as WarehouseZoneId[]).forEach((zId) => {
      for (const p of zones[zId].pallets) {
        map[zId].set(p.id, p);
      }
    });
    return map;
  }, [zones]);

  const palletById = palletsByIdByZone[zoneId];

  const isOrphanTask = useCallback(
    (cc: CycleCountTask): boolean => {
      if (isEmptySlotTask(cc)) return false;
      const ownerZone: WarehouseZoneId = cc.scopeZoneId ?? zoneId;
      const ownerPalletMap = palletsByIdByZone[ownerZone];
      const ext = cc as CycleCountTask & {
        sheetKind?: 'location' | 'product';
        componentIds?: string[];
      };
      if (ext.sheetKind === 'product' && Array.isArray(ext.componentIds)) {
        if (ext.componentIds.length === 0) return true;
        return ext.componentIds.every((pid) => {
          const pal = ownerPalletMap.get(pid);
          return !pal || Boolean(pal.dateOut);
        });
      }
      if (!cc.palletId) return false;
      const pallet = ownerPalletMap.get(cc.palletId);
      return !pallet || Boolean(pallet.dateOut);
    },
    [palletsByIdByZone, zoneId]
  );

  useEffect(() => {
    const autoCancelNote =
      'Hủy tự động: hàng không còn trong kho (đã xuất/dọn kệ)';
    const staleTasks = cycleCounts.filter(
      (cc) =>
        (cc.status === 'pending' || cc.status === 'variance_pending') &&
        isOrphanTask(cc)
    );
    if (staleTasks.length === 0) return;

    for (const cc of staleTasks) {
      const nextNote = cc.note?.includes(autoCancelNote)
        ? cc.note
        : cc.note
        ? `${cc.note} · ${autoCancelNote}`
        : autoCancelNote;
      onUpdateCycleCount(
        {
          ...cc,
          status: 'cancelled',
          note: nextNote,
        },
        undefined,
        cc.scopeZoneId ?? zoneId
      );
    }
  }, [cycleCounts, zones, zoneId, isOrphanTask, onUpdateCycleCount]);

  const activeZoneData = useMemo(
    () =>
      buildZoneSlotEntries(zoneId, currentZone, layout, slotAssignments, abcResult),
    [zoneId, currentZone, layout, slotAssignments, abcResult]
  );

  // ABC counts for on-rack non-pending items in selected zone
  const abcStats = useMemo(() => {
    const counts: Record<AbcClass, { count: number; value: number }> = {
      A: { count: 0, value: 0 },
      B: { count: 0, value: 0 },
      C: { count: 0, value: 0 },
    };
    let totalVal = 0;
    for (const entry of activeZoneData.entries) {
      if (!entry.pallet || entry.isPendingWorkflow) continue;
      const cls = entry.abcClass || 'C';
      const val = Math.max(0, (entry.pallet.qty || 0) * (entry.pallet.price || 0));
      counts[cls].count += 1;
      counts[cls].value += val;
      totalVal += val;
    }
    return {
      A: {
        count: counts.A.count,
        valuePct: totalVal > 0 ? (counts.A.value / totalVal) * 100 : 0,
      },
      B: {
        count: counts.B.count,
        valuePct: totalVal > 0 ? (counts.B.value / totalVal) * 100 : 0,
      },
      C: {
        count: counts.C.count,
        valuePct: totalVal > 0 ? (counts.C.value / totalVal) * 100 : 0,
      },
    };
  }, [activeZoneData]);

  const sessions = useMemo<CountSessionSummary[]>(() => {
    const map = new Map<string, CountSessionSummary>();
    const visibleActiveBySid = new Map<string, number>();

    for (const cc of cycleCounts) {
      const sid = cc.sessionId || 'cc_lacuu';
      const mode: 'cycle' | 'full' = cc.countMode === 'full' ? 'full' : 'cycle';
      const emptyTask = isEmptySlotTask(cc);
      const orphan = isOrphanTask(cc);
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

      if (!orphan) {
        visibleActiveBySid.set(sid, (visibleActiveBySid.get(sid) || 0) + 1);
      }

      item.totalBookQty += cc.bookQty;
      if (cc.countedQty !== null) {
        item.totalCountedQty += cc.countedQty;
        if (!emptyTask) {
          const ownerZone: WarehouseZoneId = cc.scopeZoneId ?? zoneId;
          const unitPrice =
            typeof cc.unitPrice === 'number'
              ? cc.unitPrice
              : palletsByIdByZone[ownerZone].get(cc.palletId)?.price || 0;
          item.varianceValue += (cc.countedQty - cc.bookQty) * unitPrice;
        }
      }

      if (cc.status === 'pending') {
        if (!orphan) {
          item.pendingCount += 1;
          item.unfinishedCount += 1;
        }
      } else if (cc.status === 'counted_match') {
        item.done += 1;
        item.matchCount += 1;
      } else if (cc.status === 'variance_pending') {
        item.varianceCount += 1;
        if (!orphan) {
          item.unfinishedCount += 1;
        }
      } else if (cc.status === 'approved') {
        item.done += 1;
        item.varianceCount += 1;
      }
    }

    const list = Array.from(map.values());
    list.forEach((s) => {
      s.abcClasses.sort((a, b) => ABC_ORDER[a] - ABC_ORDER[b]);
      const activeTotal = s.total - s.cancelledCount;
      const visibleActiveCount = visibleActiveBySid.get(s.sessionId) || 0;
      const allHiddenOrCancelled = s.total > 0 && visibleActiveCount === 0;
      s.pct =
        activeTotal > 0
          ? Math.round((s.done / activeTotal) * 100)
          : s.total > 0
          ? 100
          : 0;
      s.isCompleted =
        (activeTotal > 0 && s.unfinishedCount === 0) || allHiddenOrCancelled;
    });
    return list;
  }, [cycleCounts, palletsByIdByZone, zoneId, isOrphanTask]);

  const { openSessions, completedSessions } = useMemo(() => {
    const sortNewest = (a: CountSessionSummary, b: CountSessionSummary) => {
      const cmp = (b.createdAt || '').localeCompare(a.createdAt || '');
      if (cmp !== 0) return cmp;
      return b.sessionId.localeCompare(a.sessionId);
    };
    const open = sessions.filter((s) => s.unfinishedCount > 0).sort(sortNewest);
    const completed = sessions
      .filter((s) => s.unfinishedCount === 0)
      .sort(sortNewest);
    return { openSessions: open, completedSessions: completed };
  }, [sessions]);

  const tasksBySession = useMemo(() => {
    const map = new Map<string, CycleCountTask[]>();
    for (const cc of cycleCounts) {
      const sid = cc.sessionId || 'cc_lacuu';
      const arr = map.get(sid);
      if (arr) {
        arr.push(cc);
      } else {
        map.set(sid, [cc]);
      }
    }
    return map;
  }, [cycleCounts]);

  useEffect(() => {
    const currentOpenIds = new Set(openSessions.map((s) => s.sessionId));
    if (
      prevZoneIdRef.current !== zoneId ||
      prevOpenSessionIdsRef.current === null
    ) {
      prevZoneIdRef.current = zoneId;
      prevOpenSessionIdsRef.current = currentOpenIds;
      return;
    }

    const completedIdSet = new Set(completedSessions.map((s) => s.sessionId));
    const newlyCompletedIds: string[] = [];
    prevOpenSessionIdsRef.current.forEach((sid) => {
      if (!currentOpenIds.has(sid) && completedIdSet.has(sid)) {
        newlyCompletedIds.push(sid);
      }
    });

    prevOpenSessionIdsRef.current = currentOpenIds;

    if (newlyCompletedIds.length > 0) {
      setCompletionNotice(
        `Hoàn tất đợt kiểm kê ${newlyCompletedIds[0]} — đã chuyển vào Lịch sử kiểm kê`
      );
    }
  }, [zoneId, openSessions, completedSessions]);

  useEffect(() => {
    if (!completionNotice) return;
    const timer = window.setTimeout(() => {
      setCompletionNotice(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [completionNotice]);

  const hasIncompleteFullSession = useMemo(
    () => sessions.some((s) => s.countMode === 'full' && s.unfinishedCount > 0),
    [sessions]
  );

  // Target preview rows in both modes:
  // - Cycle: on-rack pallets filtered by selectedAbcGroups + pending-workflow items (unless skipUnfinishedPallets)
  // - Full: all occupied rack pallets + pending-workflow items (unless skipUnfinishedPallets) + empty rack slots (if includeEmptySlots)
  const targetSlots = useMemo<WarehouseSlotEntry[]>(() => {
    const groupSet = new Set(selectedAbcGroups);
    return activeZoneData.entries.filter((entry) => {
      if (!entry.pallet) {
        return countMode === 'full' && includeEmptySlots && entry.isRackSlot;
      }
      if (entry.isPendingWorkflow) {
        return !skipUnfinishedPallets;
      }
      if (countMode === 'cycle') {
        return Boolean(entry.abcClass && groupSet.has(entry.abcClass));
      }
      return true;
    });
  }, [
    activeZoneData,
    countMode,
    includeEmptySlots,
    selectedAbcGroups,
    skipUnfinishedPallets,
  ]);

  const targetRackCount = useMemo(
    () => targetSlots.filter((s) => Boolean(s.pallet) && !s.isPendingWorkflow).length,
    [targetSlots]
  );
  const targetPendingCount = useMemo(
    () => targetSlots.filter((s) => Boolean(s.pallet) && s.isPendingWorkflow).length,
    [targetSlots]
  );
  const targetEmptyCount = useMemo(
    () => targetSlots.filter((s) => !s.pallet).length,
    [targetSlots]
  );
  const skippedPendingCount = skipUnfinishedPallets
    ? activeZoneData.pendingWorkflowCount
    : 0;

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
        onUpdateCycleCount(
          { ...cc, status: 'cancelled' },
          undefined,
          cc.scopeZoneId ?? zoneId
        );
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
          scope: 'zone',
          scopeZoneId: zoneId,
          note: 'Xác nhận vị trí trống theo sơ đồ kho',
        };
      }
      const p = entry.pallet;
      const cls = entry.abcClass || 'C';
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
        unitPrice: p.price || 0,
        countedQty: null,
        status: 'pending',
        auditor: auditorName,
        countMode,
        sessionId,
        abcClass: cls,
        slotIndex: entry.slotIndex,
        isSlot: entry.isRackSlot,
        scope: 'zone',
        scopeZoneId: zoneId,
        note:
          countMode === 'full'
            ? 'Kiểm kê toàn bộ theo sơ đồ kho (đếm mù)'
            : `Kiểm kê luân phiên nhóm ${cls} theo sơ đồ kho (đếm mù)`,
      };
    });

    onAddCycleCountBatch(newTasks, zoneId);
    setSubTab('batches');
    setFilterSession(sessionId);
    setFilterAbc('all');
    setFilterStatus('all');
    window.requestAnimationFrame(() => {
      taskTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleSubmitBlindCount = (task: CycleCountTask) => {
    const raw = ccCountInputs[task.id];
    const val = parseFloat(raw);
    if (!Number.isFinite(val) || val < 0) return;
    const isMatch = val === task.bookQty;
    const ownerZone: WarehouseZoneId = task.scopeZoneId ?? zoneId;
    const savedUnitPrice =
      typeof task.unitPrice === 'number'
        ? task.unitPrice
        : palletsByIdByZone[ownerZone].get(task.palletId)?.price || 0;
    onUpdateCycleCount(
      {
        ...task,
        unitPrice: savedUnitPrice,
        countedQty: val,
        status: isMatch ? 'counted_match' : 'variance_pending',
      },
      undefined,
      ownerZone
    );
  };

  const handleConfirmEmptySlot = (task: CycleCountTask) => {
    onUpdateCycleCount(
      {
        ...task,
        countedQty: 0,
        status: 'counted_match',
      },
      undefined,
      task.scopeZoneId ?? zoneId
    );
  };

  const pendingCount = useMemo(
    () =>
      cycleCounts.filter(
        (c) => !isOrphanTask(c) && c.status === 'pending'
      ).length,
    [cycleCounts, isOrphanTask]
  );
  const variancePendingCount = useMemo(
    () =>
      cycleCounts.filter(
        (c) => !isOrphanTask(c) && c.status === 'variance_pending'
      ).length,
    [cycleCounts, isOrphanTask]
  );

  const nonOrphanCycleCounts = useMemo(
    () => cycleCounts.filter((cc) => !isOrphanTask(cc)),
    [cycleCounts, isOrphanTask]
  );

  const filteredTasks = useMemo(
    () =>
      nonOrphanCycleCounts.filter((cc) => {
        const sid = cc.sessionId || 'cc_lacuu';
        if (filterSession !== 'all' && sid !== filterSession) return false;
        if (filterAbc !== 'all') {
          if (isEmptySlotTask(cc)) return false;
          if ((cc.abcClass || 'C') !== filterAbc) return false;
        }
        if (filterStatus !== 'all' && cc.status !== filterStatus) return false;
        return true;
      }),
    [nonOrphanCycleCounts, filterSession, filterAbc, filterStatus]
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

  const fillRatio =
    activeZoneData.rackTotal > 0
      ? (activeZoneData.occupiedRack / activeZoneData.rackTotal) * 100
      : 0;

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
            Phiếu kiểm kê theo sơ đồ kho — {zoneMeta.label}
          </h2>
          <p className="text-xs text-[#64748b] mt-1">
            Đi kiểm từng vị trí theo thứ tự sơ đồ (dãy → khoang → tầng) và hàng đang chờ xử lý · Đếm mù kết hợp phân loại ABC.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#475569] font-mono-tabular">
          <span>
            Đợt: <b className="text-[#0f766e]">{sessions.length}</b>
          </span>
          <span aria-hidden="true" className="text-[#cbd5e1]">
            ·
          </span>
          <span>
            Chờ đếm PDA: <b className="text-[#0f172a]">{pendingCount}</b>
          </span>
          <span aria-hidden="true" className="text-[#cbd5e1]">
            ·
          </span>
          <span>
            Chênh lệch chờ duyệt:{' '}
            <b
              className={
                variancePendingCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'
              }
            >
              {variancePendingCount}
            </b>
          </span>
        </div>
      </div>

      {/* Sub-tab pill bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-white p-1 border border-[#dbe3ec]">
          {(
            [
              ['batches', `Các đợt kiểm kê (${openSessions.length})`],
              ['history', `Lịch sử kiểm kê (${completedSessions.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3 py-1.5 text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                subTab === key
                  ? 'bg-[#0f766e] text-white font-semibold'
                  : 'text-[#475569] hover:text-[#0f172a]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {completionNotice && (
        <div className="bg-[#ecfdf5] border border-[#a7f3d0] text-[#065f46] px-4 py-2.5 rounded-lg text-xs font-medium flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
            <span>{completionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSubTab('history');
              setCompletionNotice(null);
            }}
            className="text-[#0f766e] font-semibold hover:underline whitespace-nowrap cursor-pointer"
          >
            Xem lịch sử
          </button>
        </div>
      )}

      {/* Warehouse Map KPI Strip (visible on both sub-tabs) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-[#dbe3ec] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#e2e8f0]">
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Số vị trí kệ</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
            {activeZoneData.rackTotal}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Đang dùng</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
            {activeZoneData.occupiedRack}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Trống</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#475569] mt-1">
            {activeZoneData.emptyRack}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Cận hạn</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              activeZoneData.expiringRack > 0 ? 'text-[#c2410c]' : 'text-[#15803d]'
            }`}
          >
            {activeZoneData.expiringRack}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Khóa</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              activeZoneData.lockedRack > 0 ? 'text-[#b91c1c]' : 'text-[#475569]'
            }`}
          >
            {activeZoneData.lockedRack}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">% lấp đầy</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
            {fillRatio.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%
          </div>
        </div>
      </div>

      {subTab === 'batches' ? (
        <>
          {/* Mode Selection + Session Creator + Preview */}
          <CycleCountSessionCreator
            countMode={countMode}
            onChangeMode={setCountMode}
            selectedAbcGroups={selectedAbcGroups}
            onToggleAbcGroup={toggleAbcGroup}
            onSelectAllAbc={() => setSelectedAbcGroups(['A', 'B', 'C'])}
            onClearAllAbc={() => setSelectedAbcGroups([])}
            abcStats={abcStats}
            occupiedRackCount={activeZoneData.occupiedRack}
            pendingWorkflowCount={activeZoneData.pendingWorkflowCount}
            emptySlotCount={activeZoneData.emptyRack}
            hasIncompleteFullSession={hasIncompleteFullSession}
            ccAuditor={ccAuditor}
            onChangeAuditor={setCcAuditor}
            skipUnfinishedPallets={skipUnfinishedPallets}
            onToggleSkipUnfinished={setSkipUnfinishedPallets}
            includeEmptySlots={includeEmptySlots}
            onToggleIncludeEmptySlots={setIncludeEmptySlots}
            targetSlots={targetSlots}
            targetRackCount={targetRackCount}
            targetPendingCount={targetPendingCount}
            targetEmptyCount={targetEmptyCount}
            skippedPendingCount={skippedPendingCount}
            outCount={activeZoneData.outCount}
            isCreateDisabled={isCreateDisabled}
            onCreateSession={handleCreateSession}
          />

          {/* Open Sessions Only */}
          <CycleCountSessionList
            sessions={openSessions}
            activeSessionFilter={filterSession}
            onSelectSession={(sid) =>
              setFilterSession((prev) => (prev === sid ? 'all' : sid))
            }
            onCloseUnfinishedInSession={handleCloseUnfinishedInSession}
          />

          {/* Slot-Map Count Sheet Table & Filters */}
          <div ref={taskTableRef}>
            <CycleCountTaskTable
              zoneId={zoneId}
              sessions={sessions}
              activeSession={activeSession}
              tasks={filteredTasks}
              totalTaskCount={nonOrphanCycleCounts.length}
              palletById={palletById}
              palletsByIdByZone={palletsByIdByZone}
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
        </>
      ) : (
        <CycleCountHistoryView
          zoneId={zoneId}
          zoneLabel={zoneMeta.label}
          sessions={completedSessions}
          tasksBySession={tasksBySession}
          palletsByIdByZone={palletsByIdByZone}
          isOrphanTask={isOrphanTask}
          selectedSessionId={selectedHistorySessionId}
          onSelectSession={setSelectedHistorySessionId}
          dateFrom={historyDateFrom}
          dateTo={historyDateTo}
          auditorQuery={historyAuditorQuery}
          onChangeDateFrom={setHistoryDateFrom}
          onChangeDateTo={setHistoryDateTo}
          onChangeAuditorQuery={setHistoryAuditorQuery}
          onClearFilters={() => {
            setHistoryDateFrom('');
            setHistoryDateTo('');
            setHistoryAuditorQuery('');
          }}
        />
      )}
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
  abcStats: Record<AbcClass, { count: number; valuePct: number }>;
  occupiedRackCount: number;
  pendingWorkflowCount: number;
  emptySlotCount: number;
  hasIncompleteFullSession: boolean;
  ccAuditor: string;
  onChangeAuditor: (v: string) => void;
  skipUnfinishedPallets: boolean;
  onToggleSkipUnfinished: (v: boolean) => void;
  includeEmptySlots: boolean;
  onToggleIncludeEmptySlots: (v: boolean) => void;
  targetSlots: WarehouseSlotEntry[];
  targetRackCount: number;
  targetPendingCount: number;
  targetEmptyCount: number;
  skippedPendingCount: number;
  outCount: number;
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
  abcStats,
  occupiedRackCount,
  pendingWorkflowCount,
  emptySlotCount,
  hasIncompleteFullSession,
  ccAuditor,
  onChangeAuditor,
  skipUnfinishedPallets,
  onToggleSkipUnfinished,
  includeEmptySlots,
  onToggleIncludeEmptySlots,
  targetSlots,
  targetRackCount,
  targetPendingCount,
  targetEmptyCount,
  skippedPendingCount,
  outCount,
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
              Kiểm kê luân phiên
            </span>
            <span className="text-[11px] font-semibold text-[#0f766e]">
              Kho vận hành bình thường
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Lập phiếu theo các vị trí có pallet thuộc nhóm ABC đã chọn và hàng đang chờ xử lý. Tần suất chuẩn: A 1 lần/tháng · B 1 lần/quý · C 1 lần/6 tháng.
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
              Kiểm kê toàn bộ
            </span>
            <span className="text-[11px] font-semibold text-[#b45309]">
              Đóng băng nhập / xuất
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Kiểm 100% vị trí có hàng ({occupiedRackCount} vị trí) và {pendingWorkflowCount} hàng chờ xử lý theo sơ đồ kho, tùy chọn xác nhận luôn {emptySlotCount} ô trống.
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
              <span className="text-[#cbd5e1]" aria-hidden="true">
                ·
              </span>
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
              const stat = abcStats[cls];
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
                Vui lòng tạm dừng tiếp nhận ASN và xuất kho (Đơn xuất) cho tới khi toàn bộ phiếu kiểm kê toàn bộ được kiểm đếm hoàn tất.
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
            <span>
              Kiểm luôn vị trí trống (xác nhận sơ đồ — {emptySlotCount} ô trống)
            </span>
          </label>
        </div>
      )}

      {/* Shared Creation Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-[#e2e8f0]">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#475569] whitespace-nowrap">
              Kiểm kê viên
            </label>
            <input
              type="text"
              value={ccAuditor}
              onChange={(e) => onChangeAuditor(e.target.value)}
              placeholder="Nhập tên kiểm kê viên"
              className="bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none px-2.5 py-1.5 text-xs text-[#0f172a] w-48"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={skipUnfinishedPallets}
              onChange={(e) => onToggleSkipUnfinished(e.target.checked)}
              className="accent-[#0f766e]"
            />
            <span>Bỏ qua hàng đang chờ xử lý</span>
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
              {targetSlots.length} dòng · {targetRackCount} vị trí có hàng ·{' '}
              {targetPendingCount} chờ xử lý
              {countMode === 'full' && targetEmptyCount > 0
                ? ` · ${targetEmptyCount} ô trống`
                : ''}
              {skippedPendingCount > 0
                ? ` · ${skippedPendingCount} bị bỏ qua`
                : ''}
            </span>
          </div>
          <div className="text-[11px] text-[#64748b]">
            Tồn sổ sách chỉ hiện ở khâu lập kế hoạch; nhân viên đếm mù trên PDA không thấy số này.
          </div>
        </div>

        {targetSlots.length === 0 ? (
          <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-4 py-3 text-xs text-[#64748b]">
            {countMode === 'cycle' &&
            selectedAbcGroups.length === 0 &&
            skipUnfinishedPallets
              ? 'Không có vị trí nào thoả nhóm đã chọn (chưa chọn nhóm A, B hoặc C).'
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
                  const p = entry.pallet;
                  return (
                    <tr key={entry.key} className="hover:bg-[#f8fafc]">
                      <td className="py-1.5 px-3 font-mono-tabular font-semibold text-[#0f766e] whitespace-nowrap">
                        {entry.locationCode}
                      </td>
                      <td className="py-1.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium ${SLOT_STATE_CLS[entry.slotState]}`}
                        >
                          {entry.statusLabel}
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
                          <span className="text-[#64748b]">
                            Ô trống — chờ xác nhận sơ đồ
                          </span>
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
          Tổng hợp xem trước: {targetRackCount} vị trí có hàng ·{' '}
          {targetPendingCount} hàng chờ xử lý
          {countMode === 'full' && targetEmptyCount > 0
            ? ` · ${targetEmptyCount} ô trống`
            : ''}{' '}
          · {skippedPendingCount} chờ xử lý bị bỏ qua · Đã xuất kho (không kiểm):{' '}
          {outCount} pallet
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
  const [confirmCloseSessionId, setConfirmCloseSessionId] = useState<
    string | null
  >(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[#0f172a]">
          Các đợt kiểm kê đang mở ({sessions.length})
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

      {sessions.length === 0 ? (
        <div className="bg-white border border-dashed border-[#cbd5e1] rounded-xl px-5 py-6 text-center text-xs text-[#64748b]">
          Hiện chưa có đợt kiểm kê nào đang mở. Tạo đợt mới ở phía trên hoặc xem các đợt đã hoàn tất tại mục{' '}
          <span className="font-medium text-[#0f766e]">Lịch sử kiểm kê</span>.
        </div>
      ) : (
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
                  {s.countMode === 'full' ? 'Toàn bộ' : 'Luân phiên'}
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
                <div>Kiểm kê viên: {formatAuditorDisplay(s.auditor)}</div>
                <div className="font-mono-tabular text-[11px] text-[#64748b]">
                  {s.total} vị trí · {s.occupiedCount} có hàng · {s.emptyCount} trống
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-mono-tabular">
                  <span className="text-[#475569]">
                    Tiến độ: {s.done}/{activeTotal}
                    {s.cancelledCount > 0
                      ? ` (Đã đóng: ${s.cancelledCount})`
                      : ''}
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
                    <b
                      className={
                        s.varianceCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'
                      }
                    >
                      {s.varianceCount}
                    </b>
                  </div>
                  <div className="text-[#475569]">
                    Sổ sách: <b className="text-[#0f172a]">{s.totalBookQty}</b> · Thực
                    tế: <b className="text-[#0f172a]">{s.totalCountedQty}</b>
                  </div>
                  <div className="text-[#475569]">
                    Chênh lệch giá trị:{' '}
                    <b
                      className={
                        s.varianceValue === 0 ? 'text-[#15803d]' : 'text-[#b45309]'
                      }
                    >
                      {s.varianceValue > 0
                        ? `+${fmtVND(s.varianceValue)}`
                        : fmtVND(s.varianceValue)}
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
      )}
    </div>
  );
};

interface HistoryViewProps {
  zoneId: WarehouseZoneId;
  zoneLabel: string;
  sessions: CountSessionSummary[];
  tasksBySession: Map<string, CycleCountTask[]>;
  palletsByIdByZone: Record<WarehouseZoneId, Map<string, PalletRecord>>;
  isOrphanTask: (cc: CycleCountTask) => boolean;
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
  dateFrom: string;
  dateTo: string;
  auditorQuery: string;
  onChangeDateFrom: (val: string) => void;
  onChangeDateTo: (val: string) => void;
  onChangeAuditorQuery: (val: string) => void;
  onClearFilters: () => void;
}

function getSessionScopeLabel(
  zoneLabel: string,
  session: CountSessionSummary,
  sessionTasks: CycleCountTask[]
): string {
  const modeLabel = session.countMode === 'full' ? 'Toàn bộ' : 'Luân phiên';
  const hasSheetKind = sessionTasks.some(
    (t) => 'sheetKind' in t && Boolean((t as { sheetKind?: string }).sheetKind)
  );
  if (!hasSheetKind) {
    return `${zoneLabel} · ${modeLabel}`;
  }
  const hasProductSheet = sessionTasks.some(
    (t) => (t as { sheetKind?: string }).sheetKind === 'product'
  );
  return `${zoneLabel} · ${modeLabel} · ${
    hasProductSheet ? 'Theo sản phẩm' : 'Theo vị trí'
  }`;
}

function formatMonthGroupHeading(ymKey: string): string {
  if (/^\d{4}-\d{2}$/.test(ymKey)) {
    const [year, month] = ymKey.split('-');
    return `Tháng ${month}/${year}`;
  }
  return 'Khác';
}

const CycleCountHistoryView: React.FC<HistoryViewProps> = ({
  zoneId,
  zoneLabel,
  sessions,
  tasksBySession,
  palletsByIdByZone,
  isOrphanTask,
  selectedSessionId,
  onSelectSession,
  dateFrom,
  dateTo,
  auditorQuery,
  onChangeDateFrom,
  onChangeDateTo,
  onChangeAuditorQuery,
  onClearFilters,
}) => {
  const hasFilters =
    Boolean(dateFrom) || Boolean(dateTo) || auditorQuery.trim().length > 0;

  const filteredSessions = useMemo(() => {
    const q = auditorQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      const datePart = (s.createdAt || '').slice(0, 10);
      if (dateFrom && datePart < dateFrom) return false;
      if (dateTo && datePart > dateTo) return false;
      if (q) {
        const aud = formatAuditorDisplay(s.auditor).toLowerCase();
        if (!aud.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, dateFrom, dateTo, auditorQuery]);

  const monthGroups = useMemo(() => {
    if (filteredSessions.length <= 20) return null;
    const groups: Array<{ key: string; label: string; items: CountSessionSummary[] }> =
      [];
    const indexByKey = new Map<string, number>();
    for (const s of filteredSessions) {
      const rawYm = (s.createdAt || '').slice(0, 7);
      const ymKey = /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : 'other';
      const existingIdx = indexByKey.get(ymKey);
      if (existingIdx !== undefined) {
        groups[existingIdx].items.push(s);
      } else {
        indexByKey.set(ymKey, groups.length);
        groups.push({
          key: ymKey,
          label: formatMonthGroupHeading(ymKey),
          items: [s],
        });
      }
    }
    return groups;
  }, [filteredSessions]);

  const selectedSession = useMemo(
    () =>
      selectedSessionId
        ? sessions.find((s) => s.sessionId === selectedSessionId) || null
        : null,
    [sessions, selectedSessionId]
  );

  if (selectedSession) {
    const detailTasks = tasksBySession.get(selectedSession.sessionId) || [];
    const scopeLabel = getSessionScopeLabel(
      zoneLabel,
      selectedSession,
      detailTasks
    );

    return (
      <div className="bg-white border border-[#dbe3ec] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onSelectSession(null)}
            className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#0f172a] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#0f766e]" />
            Quay lại danh sách
          </button>

          <span className="inline-flex items-center gap-1.5 bg-[#ccfbf1] text-[#0f766e] px-2.5 py-1 text-xs font-semibold">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Hoàn tất
          </span>
        </div>

        <div className="bg-[#f8fafc] border border-[#dbe3ec] px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-[#0f172a] flex flex-wrap items-center gap-2">
              <span>{scopeLabel}</span>
              {selectedSession.abcClasses.map((cls) => (
                <span
                  key={cls}
                  className={`px-1.5 py-0 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                >
                  {cls}
                </span>
              ))}
            </div>
            <div className="text-[#475569] font-mono-tabular">
              Ngày tạo: <b className="text-[#0f172a]">{selectedSession.createdAt}</b>
              {' · '}
              Kiểm kê viên:{' '}
              <span className="font-sans text-[#0f172a] font-medium">
                {formatAuditorDisplay(selectedSession.auditor)}
              </span>
              {' · '}
              <b className="text-[#0f766e]">
                {selectedSession.total} dòng ({selectedSession.occupiedCount} có hàng ·{' '}
                {selectedSession.emptyCount} trống)
              </b>
            </div>
          </div>

          <div className="font-mono-tabular text-[#334155] text-right space-y-0.5">
            <div>
              Khớp: <b className="text-[#15803d]">{selectedSession.matchCount}</b> ·
              Lệch:{' '}
              <b
                className={
                  selectedSession.varianceCount > 0
                    ? 'text-[#b45309]'
                    : 'text-[#15803d]'
                }
              >
                {selectedSession.varianceCount}
              </b>
              {' · '}
              SL sổ: <b>{selectedSession.totalBookQty}</b> · SL đếm:{' '}
              <b>{selectedSession.totalCountedQty}</b>
            </div>
            <div>
              Giá trị lệch:{' '}
              <b
                className={
                  selectedSession.varianceValue === 0
                    ? 'text-[#15803d]'
                    : 'text-[#b45309]'
                }
              >
                {selectedSession.varianceValue > 0
                  ? `+${fmtVND(selectedSession.varianceValue)}`
                  : fmtVND(selectedSession.varianceValue)}
              </b>
            </div>
          </div>
        </div>

        <div className="text-[11px] text-[#64748b] flex items-center gap-1.5">
          <Lock className="w-3 h-3" />
          Chế độ chỉ đọc — phiếu kiểm kê đã hoàn tất, không thể nhập hoặc chỉnh sửa dữ liệu.
        </div>

        <div className="overflow-x-auto border border-[#dbe3ec]">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                <th className="py-2.5 px-3">Vị trí / Sản phẩm</th>
                <th className="py-2.5 px-3 text-right">SL sổ</th>
                <th className="py-2.5 px-3 text-right">SL đếm</th>
                <th className="py-2.5 px-3 text-right">Lệch ±</th>
                <th className="py-2.5 px-3">Trạng thái</th>
                <th className="py-2.5 px-3">Người duyệt</th>
                <th className="py-2.5 px-3">Ghi chú</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e2e8f0]">
              {detailTasks.map((cc) => {
                const emptySlot = isEmptySlotTask(cc);
                const ownerZone: WarehouseZoneId = cc.scopeZoneId ?? zoneId;
                const pallet = cc.palletId
                  ? palletsByIdByZone[ownerZone].get(cc.palletId)
                  : undefined;
                const orphan = isOrphanTask(cc);
                const diff =
                  cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;

                return (
                  <tr key={cc.id} className="hover:bg-[#f8fafc]">
                    <td className="py-2.5 px-3">
                      <div className="font-mono-tabular text-[#0f766e] font-semibold">
                        {cc.locationCode}
                      </div>
                      {emptySlot ? (
                        <div className="text-[11px] text-[#64748b]">
                          Vị trí trống trên sơ đồ
                        </div>
                      ) : (
                        <div className="text-[11px] text-[#0f172a]">
                          {pallet?.skuCode ? `${pallet.skuCode} · ` : ''}
                          <span className="font-medium">{cc.itemName}</span>
                          {cc.palletCode ? ` · ${cc.palletCode}` : ''}
                          {cc.lotNumber && cc.lotNumber !== '—'
                            ? ` · Lô ${cc.lotNumber}`
                            : ''}
                          {orphan && (
                            <span className="ml-1.5 inline-block bg-[#f1f5f9] text-[#475569] px-1.5 py-0 text-[10px] font-medium">
                              Hàng không còn
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#0f172a]">
                      {cc.bookQty}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#0f172a]">
                      {cc.countedQty !== null ? cc.countedQty : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {diff === null ? (
                        <span className="text-[#94a3b8]">—</span>
                      ) : diff === 0 ? (
                        <span className="text-[#15803d]">0</span>
                      ) : (
                        <span className="text-[#b45309] font-semibold">
                          {diff > 0 ? `+${diff}` : diff}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {cc.status === 'counted_match' && (
                        <span className="text-[#15803d] font-medium">
                          {emptySlot ? 'Khớp (Trống)' : 'Khớp sổ sách'}
                        </span>
                      )}
                      {cc.status === 'approved' && (
                        <span className="text-[#0284c7] font-medium">
                          Đã phê duyệt điều chỉnh
                        </span>
                      )}
                      {cc.status === 'cancelled' && (
                        <span className="inline-block bg-[#f1f5f9] text-[#475569] px-2 py-0.5 text-[11px]">
                          Đã đóng / Huỷ
                        </span>
                      )}
                      {cc.status === 'pending' && (
                        <span className="text-[#64748b]">Chờ đếm PDA</span>
                      )}
                      {cc.status === 'variance_pending' && (
                        <span className="text-[#b45309]">Chênh lệch chờ duyệt</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[#475569] whitespace-nowrap">
                      {cc.status === 'approved' ? 'Quản lý kho' : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-[#475569]">
                      {cc.note || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const renderSessionRows = (items: CountSessionSummary[]) => (
    <div className="overflow-x-auto border border-[#dbe3ec] bg-white">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
            <th className="py-2.5 px-3">Ngày tạo</th>
            <th className="py-2.5 px-3">Phạm vi</th>
            <th className="py-2.5 px-3">Người kiểm kê</th>
            <th className="py-2.5 px-3 text-right">Tổng dòng</th>
            <th className="py-2.5 px-3 text-right">Khớp</th>
            <th className="py-2.5 px-3 text-right">Lệch</th>
            <th className="py-2.5 px-3 text-right">Giá trị lệch</th>
            <th className="py-2.5 px-3">Trạng thái</th>
            <th className="py-2.5 px-3 text-right">Chi tiết</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#e2e8f0]">
          {items.map((s) => {
            const sessionTasks = tasksBySession.get(s.sessionId) || [];
            const scopeLabel = getSessionScopeLabel(zoneLabel, s, sessionTasks);
            return (
              <tr
                key={s.sessionId}
                onClick={() => onSelectSession(s.sessionId)}
                className="hover:bg-[#0f766e]/[0.04] cursor-pointer"
              >
                <td className="py-2.5 px-3 font-mono-tabular text-[#0f172a] font-medium whitespace-nowrap">
                  {s.createdAt}
                </td>
                <td className="py-2.5 px-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[#0f172a] font-medium">
                      {scopeLabel}
                    </span>
                    {s.abcClasses.map((cls) => (
                      <span
                        key={cls}
                        className={`px-1.5 py-0 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                      >
                        {cls}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="py-2.5 px-3 text-[#475569] whitespace-nowrap">
                  {formatAuditorDisplay(s.auditor)}
                </td>
                <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#0f172a]">
                  {s.total}
                </td>
                <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap font-semibold text-[#15803d]">
                  {s.matchCount}
                </td>
                <td
                  className={`py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap font-semibold ${
                    s.varianceCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'
                  }`}
                >
                  {s.varianceCount}
                </td>
                <td
                  className={`py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap font-semibold ${
                    s.varianceValue === 0 ? 'text-[#15803d]' : 'text-[#b45309]'
                  }`}
                >
                  {s.varianceValue > 0
                    ? `+${fmtVND(s.varianceValue)}`
                    : fmtVND(s.varianceValue)}
                </td>
                <td className="py-2.5 px-3 whitespace-nowrap">
                  <span className="inline-block bg-[#ccfbf1] text-[#0f766e] px-2 py-0.5 text-[11px] font-semibold">
                    Hoàn tất
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectSession(s.sessionId);
                    }}
                    className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#0f766e] font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
                  >
                    Xem chi tiết
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="bg-white border border-[#dbe3ec] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0f172a]">
            Lịch sử kiểm kê ({filteredSessions.length}/{sessions.length})
          </h3>
          <p className="text-xs text-[#64748b] mt-0.5">
            Chọn một đợt kiểm kê đã hoàn tất để xem chi tiết đối chiếu (chỉ đọc).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[#64748b]">Từ</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => onChangeDateFrom(e.target.value)}
              className="bg-[#f8fafc] border border-[#cbd5e1] px-2 py-1 text-xs text-[#0f172a] font-mono-tabular"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[#64748b]">Đến</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => onChangeDateTo(e.target.value)}
              className="bg-[#f8fafc] border border-[#cbd5e1] px-2 py-1 text-xs text-[#0f172a] font-mono-tabular"
            />
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#94a3b8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={auditorQuery}
              onChange={(e) => onChangeAuditorQuery(e.target.value)}
              placeholder="Tìm theo người kiểm kê..."
              className="bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none pl-8 pr-2.5 py-1 text-xs text-[#0f172a] w-48"
            />
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 py-1 text-xs text-[#334155] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Xóa lọc
            </button>
          )}
        </div>
      </div>

      {filteredSessions.length === 0 ? (
        <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] p-8 text-center space-y-2">
          <div className="text-xs font-medium text-[#334155]">
            {sessions.length === 0
              ? 'Chưa có đợt kiểm kê nào hoàn tất.'
              : 'Không tìm thấy đợt kiểm kê phù hợp với điều kiện tìm kiếm.'}
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="text-xs text-[#0f766e] font-semibold hover:underline cursor-pointer"
            >
              Hiển thị tất cả lịch sử
            </button>
          )}
        </div>
      ) : monthGroups ? (
        <div className="space-y-4">
          {monthGroups.map((grp) => (
            <div key={grp.key} className="space-y-2">
              <div className="text-xs font-semibold text-[#0f766e] bg-[#f0fdfa] border border-[#ccfbf1] px-3 py-1.5">
                {grp.label} ({grp.items.length} đợt)
              </div>
              {renderSessionRows(grp.items)}
            </div>
          ))}
        </div>
      ) : (
        renderSessionRows(filteredSessions)
      )}
    </div>
  );
};

interface TaskTableProps {
  zoneId: WarehouseZoneId;
  sessions: CountSessionSummary[];
  activeSession: CountSessionSummary | null;
  tasks: CycleCountTask[];
  totalTaskCount: number;
  palletById: Map<string, PalletRecord>;
  palletsByIdByZone: Record<WarehouseZoneId, Map<string, PalletRecord>>;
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
  onUpdateCycleCount: (
    task: CycleCountTask,
    adjustedQty?: number,
    targetZoneId?: WarehouseZoneId
  ) => void;
  onLocateIn3D: (palletId: string, targetZoneId?: WarehouseZoneId) => void;
}

const CycleCountTaskTable: React.FC<TaskTableProps> = ({
  zoneId,
  sessions,
  activeSession,
  tasks,
  totalTaskCount,
  palletById,
  palletsByIdByZone,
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

  const productTotalByKey = useMemo(() => {
    const seenPalletIds = new Set<string>();
    const byProduct = new Map<string, { unit: string; totalQty: number }>();

    for (const cc of tasks) {
      if (isEmptySlotTask(cc)) continue;
      if (filterStatus !== 'cancelled' && cc.status === 'cancelled') continue;
      if (filterSession === 'all' && cc.palletId) {
        if (seenPalletIds.has(cc.palletId)) continue;
        seenPalletIds.add(cc.palletId);
      }

      const pallet = cc.palletId ? palletById.get(cc.palletId) : undefined;
      const itemName = (cc.itemName || pallet?.name || 'Chưa rõ tên hàng').trim();
      const unit = (pallet?.unit || '').trim();
      const key = `${itemName.toLowerCase()}|${unit.toLowerCase()}`;

      const existing = byProduct.get(key);
      if (existing) {
        existing.totalQty += cc.bookQty || 0;
      } else {
        byProduct.set(key, {
          unit,
          totalQty: cc.bookQty || 0,
        });
      }
    }

    return byProduct;
  }, [tasks, palletById, filterSession, filterStatus]);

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
                {s.countMode === 'full' ? 'Toàn bộ' : 'Luân phiên'} · {s.createdAt}{' '}
                ({s.total} vị trí)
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
              {activeSession.countMode === 'full'
                ? 'Kiểm kê toàn bộ'
                : 'Kiểm kê luân phiên ABC'}
            </div>
            <div className="text-[#475569] font-mono-tabular">
              Kiểm kê viên:{' '}
              <span className="font-sans text-[#0f172a] font-medium">
                {formatAuditorDisplay(activeSession.auditor)}
              </span>
              {' · '}
              {activeSession.createdAt}
              {' · '}
              <b className="text-[#0f766e]">
                {activeSession.total} vị trí · {activeSession.occupiedCount} có hàng ·{' '}
                {activeSession.emptyCount} trống
              </b>
            </div>
          </div>

          {activeSession.isCompleted && (
            <div className="font-mono-tabular text-[#334155] text-right">
              <div>
                Khớp: <b className="text-[#15803d]">{activeSession.matchCount}</b> ·
                Lệch:{' '}
                <b
                  className={
                    activeSession.varianceCount > 0
                      ? 'text-[#b45309]'
                      : 'text-[#15803d]'
                  }
                >
                  {activeSession.varianceCount}
                </b>
                {' · '}
                Sổ sách: <b>{activeSession.totalBookQty}</b> vs Thực tế:{' '}
                <b>{activeSession.totalCountedQty}</b>
              </div>
              <div>
                Giá trị chênh lệch:{' '}
                <b
                  className={
                    activeSession.varianceValue === 0
                      ? 'text-[#15803d]'
                      : 'text-[#b45309]'
                  }
                >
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
                <th className="py-2.5 px-3">Kiểm kê viên</th>
                <th className="py-2.5 px-3 text-right">Tồn hệ thống</th>
                <th className="py-2.5 px-3 text-right">Tổng số lượng</th>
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
                const ownerZoneId = cc.scopeZoneId ?? zoneId;
                const pallet = cc.palletId
                  ? palletsByIdByZone[ownerZoneId].get(cc.palletId)
                  : undefined;

                let stateCls = SLOT_STATE_CLS.in_use;
                let stateLabel = 'Đang dùng';
                if (emptySlot) {
                  stateCls = SLOT_STATE_CLS.empty;
                  stateLabel = 'Trống';
                } else if (pallet) {
                  if (palletStatus(pallet).out) {
                    stateCls = 'bg-[#f1f5f9] text-[#475569]';
                    stateLabel = 'Đã xuất';
                  } else {
                    const meta = getPalletSlotMeta(
                      pallet,
                      typeof cc.slotIndex === 'number'
                    );
                    stateCls = SLOT_STATE_CLS[meta.slotState];
                    stateLabel = meta.statusLabel;
                  }
                }

                const diff =
                  cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;
                const cls: AbcClass | undefined = emptySlot
                  ? undefined
                  : cc.abcClass || 'C';
                const expiryState = pallet
                  ? palletStatus(pallet).expiryState
                  : 'none';
                const itemNameKey = (
                  cc.itemName ||
                  pallet?.name ||
                  'Chưa rõ tên hàng'
                )
                  .trim()
                  .toLowerCase();
                const unitKey = (pallet?.unit || '').trim().toLowerCase();
                const productSummary =
                  !emptySlot &&
                  !(filterStatus !== 'cancelled' && cc.status === 'cancelled')
                    ? productTotalByKey.get(`${itemNameKey}|${unitKey}`)
                    : undefined;

                return (
                  <tr key={cc.id} className="hover:bg-[#0f766e]/[0.04]">
                    <td className="py-2.5 px-3 font-mono-tabular text-[#0f766e] font-semibold whitespace-nowrap">
                      {cc.locationCode}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium ${stateCls}`}
                        >
                          {stateLabel}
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
                        <span className="text-[#64748b]">
                          Vị trí trống trên sơ đồ
                        </span>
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
                    <td className="py-2.5 px-3 text-[#475569] whitespace-nowrap">
                      {formatAuditorDisplay(cc.auditor)}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {isPending && !emptySlot ? (
                        <span className="text-[#64748b] inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" /> Đã ẩn (đếm mù)
                        </span>
                      ) : (
                        cc.bookQty
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right font-semibold text-[#0f766e] whitespace-nowrap">
                      {productSummary ? (
                        <>
                          {productSummary.totalQty.toLocaleString('vi-VN')}
                          {productSummary.unit ? ` ${productSummary.unit}` : ''}
                        </>
                      ) : (
                        <span className="text-[#94a3b8] font-normal">—</span>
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
                            onChange={(e) =>
                              onChangeCountInput(cc.id, e.target.value)
                            }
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
                                  cc.countedQty ?? undefined,
                                  ownerZoneId
                                )
                              }
                              className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                            >
                              Phê duyệt điều chỉnh
                            </button>
                          )}
                        {cc.palletId && pallet ? (
                          <button
                            type="button"
                            onClick={() => onLocateIn3D(cc.palletId, ownerZoneId)}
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
