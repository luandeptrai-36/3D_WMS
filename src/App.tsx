import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AsnRecord,
  CycleCountTask,
  IoPalletSummary,
  IoRecord,
  MovementLogEntry,
  OutboundOrder,
  PalletMoveCommand,
  PalletRecord,
  StorageType,
  WarehouseLayout,
  WarehouseParams,
  WarehouseZoneId,
  ZoneStore,
} from './types/warehouse';
import {
  AUTO_SYNC_ZONE_LAYOUT,
  DEFAULT_PARAMS_BY_ZONE,
  WAREHOUSE_ZONES,
  assignBatchPutAwaySlots,
  computeAbcClassification,
  computeLayout,
  computeZoneTargetLayout,
  createInitialAsnsForZone,
  createInitialCycleCountsForZone,
  createInitialPalletsForZone,
  deriveProductGroup,
  fmtDate,
  generateStandardLotCode,
  locLabel,
  nextLotSequenceForDay,
  normalizeLegacyLocLabel,
  nowLocalISO,
  palletStatus,
  resolveSlotAssignments,
  slotIndexToRCL,
  suggestFefoFifoAllocation,
  todayISO,
} from './utils/warehouseMath';
import { WarehouseSidebar } from './components/WarehouseSidebar';
import { Warehouse3DViewport } from './components/Warehouse3DViewport';
import { PalletManagerTab } from './components/PalletManagerTab';
import { WmsSubTab, WmsWorkflowTab } from './components/WmsWorkflowTab';
import { CycleCountTab } from './components/CycleCountTab';
import { OutboundSubTab, OutboundWorkflowTab } from './components/OutboundWorkflowTab';
import { IoSignatureTab } from './components/IoSignatureTab';
import { ImageLightboxModal, PalletDetailModal } from './components/Modals';
import { defaultCategoryForZone } from './utils/gs1Barcode';

type ActiveTab = 'warehouse' | 'pallets' | 'wms' | 'cycle' | 'outbound' | 'io';

const ZONE_ORDER: WarehouseZoneId[] = ['normal', 'material', 'cold'];
const STORAGE_KEY_V2 = 'khovand3d_zones_v2';

function createDefaultZoneStore(zoneId: WarehouseZoneId): ZoneStore {
  return {
    params: { ...DEFAULT_PARAMS_BY_ZONE[zoneId] },
    pallets: createInitialPalletsForZone(zoneId),
    ioRecords: [],
    asns: createInitialAsnsForZone(zoneId),
    cycleCounts: createInitialCycleCountsForZone(zoneId),
    outboundOrders: [],
  };
}

function isLegacyDefaultParams(p?: Partial<WarehouseParams> | null): boolean {
  if (!p) return true;
  return (
    p.orientation === 'length' &&
    p.L === 36 &&
    p.W === 22 &&
    p.H === 8 &&
    p.plL === 1.2 &&
    p.plW === 1.0 &&
    p.plH === 1.4 &&
    p.aisle === 3.0 &&
    p.lvlGap === 0.2 &&
    p.topGap === 0.5 &&
    p.wallGap === 0.5 &&
    p.wgtPerPallet === 500 &&
    p.volPerPallet === 1.8
  );
}

function normalizeZoneStore(zoneId: WarehouseZoneId, store?: ZoneStore): ZoneStore {
  if (!store || !Array.isArray(store.pallets)) {
    return createDefaultZoneStore(zoneId);
  }
  const effectiveParams = isLegacyDefaultParams(store.params)
    ? { ...DEFAULT_PARAMS_BY_ZONE[zoneId] }
    : store.params;
  const today = todayISO();
  const hasLegacySkewedSeed = store.pallets.some(
    (p) =>
      (p.id === 'p1' || p.id === 'mat_p1' || p.id === 'cold_p1') &&
      typeof p.createdAtMs !== 'number' &&
      !!p.dateIn &&
      p.dateIn > today
  );
  if (hasLegacySkewedSeed) {
    return {
      ...store,
      params: effectiveParams,
      pallets: createInitialPalletsForZone(zoneId),
      outboundOrders: Array.isArray(store.outboundOrders) ? store.outboundOrders : [],
    };
  }
  const usedCodes = new Set(
    store.pallets.map((p) => p.code).filter((c) => c && !/^(VL|KL)-/.test(c))
  );
  const normalizeLegacyPalletCode = (val?: string) => {
    if (!val || !/^(VL|KL)-/.test(val)) return val;
    const candidate = val.replace(/^(VL|KL)-/, 'PL-');
    if (usedCodes.has(candidate)) return val;
    usedCodes.add(candidate);
    return candidate;
  };
  const normalizedPallets = store.pallets.map((p, idx) => {
    const normalizedCode = normalizeLegacyPalletCode(p.code) || p.code;
    const normalizedParentBatch = p.parentBatch
      ? p.parentBatch.replace(/^(VL|KL)-/, 'PL-')
      : p.parentBatch;
    const normalizedHistory = Array.isArray(p.movementHistory)
      ? p.movementHistory.map((mv) => ({
          ...mv,
          fromLoc: normalizeLegacyLocLabel(mv.fromLoc, zoneId),
          toLoc: normalizeLegacyLocLabel(mv.toLoc, zoneId),
        }))
      : p.movementHistory;
    if (typeof p.createdAtMs === 'number' && Number.isFinite(p.createdAtMs)) {
      return {
        ...p,
        code: normalizedCode,
        parentBatch: normalizedParentBatch,
        movementHistory: normalizedHistory,
      };
    }
    const baseMs = p.dateIn ? Date.parse(`${p.dateIn}T08:00:00`) : Date.now();
    const codeMatch = normalizedCode.match(/(\d+)/);
    const seq = codeMatch ? parseInt(codeMatch[1], 10) : idx + 1;
    return {
      ...p,
      code: normalizedCode,
      parentBatch: normalizedParentBatch,
      movementHistory: normalizedHistory,
      createdAtMs: (Number.isFinite(baseMs) ? baseMs : Date.now()) + seq * 1000 + idx,
    };
  });
  const normalizedAsns = Array.isArray(store.asns)
    ? store.asns.map((a) =>
        a.qcInspector === 'Trần Thị Mai (QC)' || a.qcInspector === 'Lê Minh Khôi (QC)'
          ? { ...a, qcInspector: '' }
          : a
      )
    : createInitialAsnsForZone(zoneId);
  const abcForNormalize = computeAbcClassification(normalizedPallets);
  const normalizedCycleCounts = Array.isArray(store.cycleCounts)
    ? store.cycleCounts.map((cc) => {
        const matchedPallet = normalizedPallets.find((p) => p.id === cc.palletId);
        return {
          ...cc,
          palletCode: cc.palletCode ? cc.palletCode.replace(/^(VL|KL)-/, 'PL-') : cc.palletCode,
          locationCode: normalizeLegacyLocLabel(cc.locationCode, zoneId),
          countMode: cc.countMode ?? 'cycle',
          sessionId: cc.sessionId ?? 'cc_lacuu',
          abcClass:
            cc.abcClass ??
            abcForNormalize.classMap.get(cc.palletId) ??
            matchedPallet?.abcClass ??
            'C',
          scope: cc.scope,
          scopeZoneId: cc.scopeZoneId ?? zoneId,
        };
      })
    : createInitialCycleCountsForZone(zoneId);
  return {
    ...store,
    params: effectiveParams,
    pallets: normalizedPallets,
    asns: normalizedAsns,
    cycleCounts: normalizedCycleCounts,
    outboundOrders: Array.isArray(store.outboundOrders) ? store.outboundOrders : [],
  };
}

function loadAllZones(): Record<WarehouseZoneId, ZoneStore> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_V2);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<WarehouseZoneId, ZoneStore>>;
      return {
        normal: normalizeZoneStore('normal', parsed.normal),
        material: normalizeZoneStore('material', parsed.material),
        cold: normalizeZoneStore('cold', parsed.cold),
      };
    }
  } catch {
    // fallback to defaults
  }
  return {
    normal: createDefaultZoneStore('normal'),
    material: createDefaultZoneStore('material'),
    cold: createDefaultZoneStore('cold'),
  };
}

export default function App() {
  const [zoneId, setZoneId] = useState<WarehouseZoneId>('normal');
  const [activeTab, setActiveTab] = useState<ActiveTab>('warehouse');
  const [wmsSubTab, setWmsSubTab] = useState<WmsSubTab>('asn');
  const [outboundSubTab, setOutboundSubTab] = useState<OutboundSubTab>('order');
  const [putAwayReturnNotice, setPutAwayReturnNotice] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [outboundReturnNotice, setOutboundReturnNotice] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [lastCreatedPalletBatch, setLastCreatedPalletBatch] = useState<{
    ids: string[];
    skuCode: string;
    createdAt: number;
  } | null>(null);
  const [zones, setZones] = useState<Record<WarehouseZoneId, ZoneStore>>(loadAllZones);

  const [highlightedSlot, setHighlightedSlot] = useState<number | null>(null);
  const [highlightedLabel, setHighlightedLabel] = useState<string | null>(null);
  const [focusSlotRequest, setFocusSlotRequest] = useState<{
    slotIndex: number;
    nonce: number;
  } | null>(null);
  const [selectedPalletId, setSelectedPalletId] = useState<string | null>(null);
  const [moveQueue, setMoveQueue] = useState<PalletMoveCommand[]>([]);

  const [detailPalletId, setDetailPalletId] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [arrangeNotice, setArrangeNotice] = useState<string | null>(null);
  const [arrangeNoticeIsWarning, setArrangeNoticeIsWarning] = useState(false);

  const zonesRef = useRef(zones);
  zonesRef.current = zones;
  const activeTabRef = useRef<ActiveTab>(activeTab);
  activeTabRef.current = activeTab;
  const moveQueueRef = useRef<PalletMoveCommand[]>(moveQueue);
  moveQueueRef.current = moveQueue;
  const putAwayReturnTimerRef = useRef<number | null>(null);
  const outboundReturnTimerRef = useRef<number | null>(null);
  const didInitSyncRef = useRef(false);

  useEffect(() => {
    if (activeTab !== 'warehouse') {
      if (putAwayReturnTimerRef.current !== null) {
        window.clearTimeout(putAwayReturnTimerRef.current);
        putAwayReturnTimerRef.current = null;
      }
      if (outboundReturnTimerRef.current !== null) {
        window.clearTimeout(outboundReturnTimerRef.current);
        outboundReturnTimerRef.current = null;
      }
    }
  }, [activeTab]);

  useEffect(() => {
    return () => {
      if (putAwayReturnTimerRef.current !== null) {
        window.clearTimeout(putAwayReturnTimerRef.current);
        putAwayReturnTimerRef.current = null;
      }
      if (outboundReturnTimerRef.current !== null) {
        window.clearTimeout(outboundReturnTimerRef.current);
        outboundReturnTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(zones));
    } catch {
      // ignore quota error
    }
  }, [zones]);

  const currentZone = zones[zoneId];
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const params = currentZone.params;
  const pallets = currentZone.pallets;
  const ioRecords = currentZone.ioRecords;
  const asns = currentZone.asns;
  const cycleCounts = currentZone.cycleCounts;
  const outboundOrders = currentZone.outboundOrders;

  const updateCurrentZone = useCallback(
    (updater: (prev: ZoneStore) => ZoneStore) => {
      setZones((prevAll) => ({
        ...prevAll,
        [zoneId]: updater(prevAll[zoneId]),
      }));
    },
    [zoneId]
  );

  const setParams = useCallback(
    (next: WarehouseParams) => {
      updateCurrentZone((z) => ({ ...z, params: next }));
    },
    [updateCurrentZone]
  );

  const setPallets = useCallback(
    (updater: PalletRecord[] | ((prev: PalletRecord[]) => PalletRecord[])) => {
      updateCurrentZone((z) => ({
        ...z,
        pallets: typeof updater === 'function' ? updater(z.pallets) : updater,
      }));
    },
    [updateCurrentZone]
  );

  const setIoRecords = useCallback(
    (updater: IoRecord[] | ((prev: IoRecord[]) => IoRecord[])) => {
      updateCurrentZone((z) => ({
        ...z,
        ioRecords: typeof updater === 'function' ? updater(z.ioRecords) : updater,
      }));
    },
    [updateCurrentZone]
  );

  const setAsns = useCallback(
    (updater: AsnRecord[] | ((prev: AsnRecord[]) => AsnRecord[])) => {
      updateCurrentZone((z) => ({
        ...z,
        asns: typeof updater === 'function' ? updater(z.asns) : updater,
      }));
    },
    [updateCurrentZone]
  );

  const setCycleCounts = useCallback(
    (updater: CycleCountTask[] | ((prev: CycleCountTask[]) => CycleCountTask[])) => {
      updateCurrentZone((z) => ({
        ...z,
        cycleCounts: typeof updater === 'function' ? updater(z.cycleCounts) : updater,
      }));
    },
    [updateCurrentZone]
  );

  const setOutboundOrders = useCallback(
    (updater: OutboundOrder[] | ((prev: OutboundOrder[]) => OutboundOrder[])) => {
      updateCurrentZone((z) => ({
        ...z,
        outboundOrders:
          typeof updater === 'function' ? updater(z.outboundOrders) : updater,
      }));
    },
    [updateCurrentZone]
  );

  const handleSwitchZone = (nextZone: WarehouseZoneId) => {
    if (putAwayReturnTimerRef.current !== null) {
      window.clearTimeout(putAwayReturnTimerRef.current);
      putAwayReturnTimerRef.current = null;
    }
    if (outboundReturnTimerRef.current !== null) {
      window.clearTimeout(outboundReturnTimerRef.current);
      outboundReturnTimerRef.current = null;
    }
    setPutAwayReturnNotice(null);
    setOutboundReturnNotice(null);
    setLastCreatedPalletBatch(null);
    setZoneId(nextZone);
    setHighlightedSlot(null);
    setHighlightedLabel(null);
    setFocusSlotRequest(null);
    setSelectedPalletId(null);
    setMoveQueue([]);
    setDetailPalletId(null);
    setArrangeNotice(null);
  };

  const clearPutAwayReturnNotice = useCallback(() => {
    setPutAwayReturnNotice(null);
  }, []);

  const clearOutboundReturnNotice = useCallback(() => {
    setOutboundReturnNotice(null);
  }, []);

  const clearLastCreatedPalletBatch = useCallback(() => {
    setLastCreatedPalletBatch(null);
  }, []);

  const reservedPalletDoMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ord of outboundOrders) {
      if (
        ord.status === 'allocated' ||
        ord.status === 'picking' ||
        ord.status === 'packed' ||
        ord.status === 'awaiting_approval'
      ) {
        for (const pid of ord.allocatedPalletIds) {
          if (!map.has(pid)) map.set(pid, ord.doCode);
        }
      }
    }
    return map;
  }, [outboundOrders]);

  const layoutsByZone = useMemo<Record<WarehouseZoneId, WarehouseLayout>>(
    () => ({
      normal: computeLayout(zones.normal.params),
      material: computeLayout(zones.material.params),
      cold: computeLayout(zones.cold.params),
    }),
    [zones]
  );

  const slotAssignmentsByZone = useMemo<Record<WarehouseZoneId, Map<string, number>>>(
    () => ({
      normal: resolveSlotAssignments(zones.normal.pallets, layoutsByZone.normal.total),
      material: resolveSlotAssignments(zones.material.pallets, layoutsByZone.material.total),
      cold: resolveSlotAssignments(zones.cold.pallets, layoutsByZone.cold.total),
    }),
    [zones, layoutsByZone]
  );

  const layout = layoutsByZone[zoneId];
  const slotAssignments = slotAssignmentsByZone[zoneId];

  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const showSyncNotice = useCallback(
    (targetZoneId: WarehouseZoneId, movedCount: number, prefix?: string, durationMs = 4500) => {
      const rule = WAREHOUSE_ZONES[targetZoneId].rule;
      const syncMsg =
        movedCount > 0 ? `Đã tự động sắp xếp lại ${movedCount} pallet theo ${rule}.` : '';
      const msg = [prefix, syncMsg].filter(Boolean).join(' ');
      if (!msg) return;
      setArrangeNoticeIsWarning(false);
      setArrangeNotice(msg);
      window.setTimeout(() => setArrangeNotice(null), durationMs);
    },
    []
  );

  const runZoneSync = useCallback(
    (
      prevPallets: PalletRecord[],
      targetLayout: ReturnType<typeof computeLayout>,
      targetZoneId: WarehouseZoneId,
      preserveLockIds?: ReadonlySet<string>,
      countOnlyIds?: ReadonlySet<string>
    ): { pallets: PalletRecord[]; movedCount: number } => {
      if (targetLayout.total <= 0) return { pallets: prevPallets, movedCount: 0 };

      const lockedSlots = new Map<string, number>();
      const usedLockedSlots = new Set<number>();

      if (preserveLockIds && preserveLockIds.size > 0) {
        for (const p of prevPallets) {
          if (!preserveLockIds.has(p.id) || p.dateOut || p.staged || p.putAwayVerified === false) {
            continue;
          }
          if (
            typeof p.slotIndex === 'number' &&
            Number.isInteger(p.slotIndex) &&
            p.slotIndex >= 0 &&
            p.slotIndex < targetLayout.total &&
            !usedLockedSlots.has(p.slotIndex)
          ) {
            lockedSlots.set(p.id, p.slotIndex);
            usedLockedSlots.add(p.slotIndex);
          }
        }
      }

      for (const p of prevPallets) {
        if (lockedSlots.has(p.id)) continue;
        if (p.slotLocked !== true || p.dateOut || p.staged || p.putAwayVerified === false) continue;
        if (
          typeof p.slotIndex === 'number' &&
          Number.isInteger(p.slotIndex) &&
          p.slotIndex >= 0 &&
          p.slotIndex < targetLayout.total &&
          !usedLockedSlots.has(p.slotIndex)
        ) {
          lockedSlots.set(p.id, p.slotIndex);
          usedLockedSlots.add(p.slotIndex);
        }
      }

      const cleared = prevPallets.map((p) => {
        if (lockedSlots.has(p.id)) return p;
        return p.slotLocked ? { ...p, slotLocked: false } : p;
      });

      const abcInfo = computeAbcClassification(cleared);
      const targetMap = computeZoneTargetLayout(
        cleared,
        targetLayout,
        targetZoneId,
        lockedSlots.size > 0 ? lockedSlots : undefined
      );

      let movedCount = 0;
      const nextPallets = cleared.map((p) => {
        if (p.dateOut) return p;
        const assignedAbc = abcInfo.classMap.get(p.id);
        if (p.putAwayVerified === false) {
          return p.abcClass === assignedAbc ? p : { ...p, abcClass: assignedAbc };
        }
        const nextSlot = targetMap.get(p.id);
        const resolvedSlot = typeof nextSlot === 'number' ? nextSlot : p.slotIndex;
        const shouldCount = !countOnlyIds || countOnlyIds.has(p.id);
        if (
          shouldCount &&
          typeof p.slotIndex === 'number' &&
          typeof resolvedSlot === 'number' &&
          resolvedSlot !== p.slotIndex
        ) {
          movedCount += 1;
        }
        if (resolvedSlot === p.slotIndex && assignedAbc === p.abcClass) {
          return p;
        }
        return {
          ...p,
          abcClass: assignedAbc,
          slotIndex: resolvedSlot,
        };
      });

      return { pallets: nextPallets, movedCount };
    },
    []
  );

  const syncZoneLayout = useCallback(
    (
      targetZoneId: WarehouseZoneId,
      opts?: {
        basePallets?: PalletRecord[];
        preserveLockIds?: ReadonlySet<string>;
        countOnlyIds?: ReadonlySet<string>;
        noticePrefix?: string;
        durationMs?: number;
        silent?: boolean;
      }
    ): { pallets: PalletRecord[]; movedCount: number } => {
      const zStore = zonesRef.current[targetZoneId];
      const base = opts?.basePallets ?? zStore.pallets;
      if (!AUTO_SYNC_ZONE_LAYOUT) {
        if (opts?.basePallets) {
          const nextAll = {
            ...zonesRef.current,
            [targetZoneId]: { ...zStore, pallets: base },
          };
          zonesRef.current = nextAll;
          setZones(nextAll);
        }
        return { pallets: base, movedCount: 0 };
      }
      const zLayout = computeLayout(zStore.params);
      const { pallets: nextPallets, movedCount } = runZoneSync(
        base,
        zLayout,
        targetZoneId,
        opts?.preserveLockIds,
        opts?.countOnlyIds
      );
      const nextAll = {
        ...zonesRef.current,
        [targetZoneId]: { ...zStore, pallets: nextPallets },
      };
      zonesRef.current = nextAll;
      setZones(nextAll);
      if (!opts?.silent) {
        showSyncNotice(targetZoneId, movedCount, opts?.noticePrefix, opts?.durationMs);
      }
      return { pallets: nextPallets, movedCount };
    },
    [runZoneSync, showSyncNotice]
  );

  // Sync each zone once when the app opens
  useEffect(() => {
    if (!AUTO_SYNC_ZONE_LAYOUT || didInitSyncRef.current) return;
    didInitSyncRef.current = true;
    const prevAll = zonesRef.current;
    const nextAll: Record<WarehouseZoneId, ZoneStore> = { ...prevAll };
    let activeMoved = 0;
    let anyChanged = false;
    for (const zId of ZONE_ORDER) {
      const zStore = prevAll[zId];
      const zLayout = computeLayout(zStore.params);
      const { pallets: nextPallets, movedCount } = runZoneSync(zStore.pallets, zLayout, zId);
      if (nextPallets !== zStore.pallets) {
        anyChanged = true;
        nextAll[zId] = { ...zStore, pallets: nextPallets };
      }
      if (zId === zoneId) activeMoved = movedCount;
    }
    if (anyChanged) {
      zonesRef.current = nextAll;
      setZones(nextAll);
      if (activeMoved > 0) showSyncNotice(zoneId, activeMoved);
    }
  }, [runZoneSync, showSyncNotice, zoneId]);

  const enqueueMove = useCallback((cmd: Omit<PalletMoveCommand, 'id'>) => {
    setMoveQueue((prev) => [
      ...prev,
      { ...cmd, id: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
    ]);
  }, []);

  const applyOutboundPickToPalletsAndOrder = useCallback(
    (
      orderId: string,
      palletId: string,
      requestedPickQty?: number,
      fromSlotOverride?: number | null,
      actor = 'Xe nâng 3D'
    ) => {
      const zStore = zonesRef.current[zoneId];
      const targetOrder = zStore.outboundOrders.find((o) => o.id === orderId);
      const sourcePallet = zStore.pallets.find((p) => p.id === palletId);
      const currentAssigns = resolveSlotAssignments(zStore.pallets, layout.total);
      const effectiveFromSlot =
        typeof fromSlotOverride === 'number'
          ? fromSlotOverride
          : currentAssigns.get(palletId) ?? sourcePallet?.slotIndex ?? null;
      const fromLoc =
        typeof effectiveFromSlot === 'number' && layout.total > 0
          ? (() => {
              const { row, col, lvl } = slotIndexToRCL(effectiveFromSlot, layout);
              return locLabel(row, col, lvl, zoneId);
            })()
          : 'Kệ kho';

      if (!sourcePallet || sourcePallet.dateOut || sourcePallet.staged) {
        return {
          updatedTargetOrder: targetOrder,
          stagedPallet: sourcePallet,
          fromLoc,
          isPartial: false,
          remainingQty: sourcePallet?.qty ?? 0,
        };
      }

      const rawPickQty = requestedPickQty ?? targetOrder?.pickQtyByPallet?.[sourcePallet.id] ?? sourcePallet.qty;
      const effPickQty = Math.max(1, Math.min(sourcePallet.qty || 1, Math.round(rawPickQty)));
      const nowStr = nowLocalISO().replace('T', ' ');
      const stagedInfo = {
        orderId,
        doCode: targetOrder?.doCode || '',
        at: nowStr,
      };

      const isPartial = effPickQty < sourcePallet.qty;
      let nextPallets: PalletRecord[];
      let stagedPalletId = sourcePallet.id;
      let stagedPallet: PalletRecord;
      let remainingQty = 0;

      if (!isPartial) {
        const stageLog: MovementLogEntry = {
          id: `mv_${Date.now()}_stg`,
          time: nowStr,
          action: 'STAGING',
          fromLoc,
          toLoc: 'Bãi xuất (Chờ giao)',
          actor,
          note: `Lấy nguyên pallet (${sourcePallet.qty} ${sourcePallet.unit}) ra bãi xuất theo ${targetOrder?.doCode || ''}`,
        };
        stagedPallet = {
          ...sourcePallet,
          dateOut: '',
          slotIndex: undefined,
          slotLocked: false,
          staged: stagedInfo,
          movementHistory: [...(sourcePallet.movementHistory || []), stageLog],
        };
        nextPallets = zStore.pallets.map((p) => (p.id === sourcePallet.id ? stagedPallet : p));
      } else {
        const gPrefix = `${sourcePallet.code}-G`;
        let maxG = 0;
        for (const p of zStore.pallets) {
          if (p.code.startsWith(gPrefix)) {
            const n = parseInt(p.code.slice(gPrefix.length), 10);
            if (Number.isFinite(n) && n > maxG) maxG = n;
          }
        }
        const gNum = maxG + 1;
        const childCode = `${sourcePallet.code}-G${gNum}`;
        const childLpn = `${sourcePallet.lpnCode || sourcePallet.code}-G${gNum}`;
        const childId = `pal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        remainingQty = sourcePallet.qty - effPickQty;

        const parentLog: MovementLogEntry = {
          id: `mv_${Date.now()}_part`,
          time: nowStr,
          action: 'STAGING',
          fromLoc,
          toLoc: fromLoc,
          actor,
          note: `Xuất một phần ${effPickQty}/${sourcePallet.qty} ${sourcePallet.unit} theo ${targetOrder?.doCode || ''}, còn ${remainingQty} ${sourcePallet.unit}`,
        };
        const childLog: MovementLogEntry = {
          id: `mv_${Date.now()}_child`,
          time: nowStr,
          action: 'STAGING',
          fromLoc,
          toLoc: 'Bãi xuất (Chờ giao)',
          actor,
          note: `Tách từ ${sourcePallet.code}`,
        };

        stagedPalletId = childId;
        stagedPallet = {
          ...sourcePallet,
          id: childId,
          code: childCode,
          lpnCode: childLpn,
          parentBatch: sourcePallet.parentBatch || sourcePallet.code,
          batchIndex: undefined,
          qty: effPickQty,
          dateOut: '',
          slotIndex: undefined,
          slotLocked: false,
          staged: stagedInfo,
          putAwayVerified: true,
          movementHistory: [childLog],
        };

        const preservedSlot =
          typeof effectiveFromSlot === 'number' ? effectiveFromSlot : sourcePallet.slotIndex;
        nextPallets = [
          ...zStore.pallets.map((p) =>
            p.id === sourcePallet.id
              ? {
                  ...p,
                  qty: remainingQty,
                  slotIndex: preservedSlot,
                  movementHistory: [...(p.movementHistory || []), parentLog],
                }
              : p
          ),
          stagedPallet,
        ];
      }

      const nextOrders = zStore.outboundOrders.map((ord) => {
        if (ord.id !== orderId) return ord;
        const replaceId = (list: string[]) => {
          const mapped = list.map((id) => (id === sourcePallet.id ? stagedPalletId : id));
          return Array.from(new Set(mapped));
        };
        const nextAllocated = replaceId(ord.allocatedPalletIds);
        const nextPickedBase = ord.pickedPalletIds.includes(sourcePallet.id)
          ? replaceId(ord.pickedPalletIds)
          : ord.pickedPalletIds.includes(stagedPalletId)
          ? ord.pickedPalletIds
          : [...ord.pickedPalletIds, stagedPalletId];
        const nextPacked = replaceId(ord.packedPalletIds);
        const nextPickQtyByPallet = { ...(ord.pickQtyByPallet || {}) };
        if (isPartial) {
          delete nextPickQtyByPallet[sourcePallet.id];
        }
        nextPickQtyByPallet[stagedPalletId] = effPickQty;

        let nextPackDetails = ord.packDetails;
        if (isPartial && ord.packDetails?.[sourcePallet.id]) {
          nextPackDetails = { ...ord.packDetails };
          nextPackDetails[stagedPalletId] = {
            ...ord.packDetails[sourcePallet.id],
            palletId: stagedPalletId,
          };
          delete nextPackDetails[sourcePallet.id];
        }

        const allPicked =
          nextAllocated.length > 0 && nextAllocated.every((id) => nextPickedBase.includes(id));
        const nextStatus =
          (ord.status === 'allocated' || ord.status === 'picking') && allPicked
            ? ('picking' as const)
            : ord.status;

        return {
          ...ord,
          allocatedPalletIds: nextAllocated,
          pickQtyByPallet: nextPickQtyByPallet,
          pickedPalletIds: nextPickedBase,
          packedPalletIds: nextPacked,
          packDetails: nextPackDetails,
          status: nextStatus,
        };
      });

      const updatedTargetOrder = nextOrders.find((o) => o.id === orderId);
      const nextAll = {
        ...zonesRef.current,
        [zoneId]: {
          ...zStore,
          pallets: nextPallets,
          outboundOrders: nextOrders,
        },
      };
      zonesRef.current = nextAll;
      setZones(nextAll);

      return {
        updatedTargetOrder,
        stagedPallet,
        fromLoc,
        isPartial,
        remainingQty,
      };
    },
    [zoneId, layout]
  );

  const handleCompleteMove = useCallback(
    (cmd: PalletMoveCommand) => {
      const remainingQueue = moveQueueRef.current.filter((item) => item.id !== cmd.id);
      moveQueueRef.current = remainingQueue;
      setMoveQueue((prev) => prev.filter((item) => item.id !== cmd.id));
      const nowStr = nowLocalISO().replace('T', ' ');

      const slotToLabel = (slotIdx: number | null) => {
        if (slotIdx === null || layout.total <= 0) return 'Bãi xe nhập / xuất';
        const { row, col, lvl } = slotIndexToRCL(slotIdx, layout);
        return locLabel(row, col, lvl, zoneId);
      };

      const currentPallets = zonesRef.current[zoneId].pallets;

      if (cmd.kind === 'outbound') {
        if (cmd.source === 'outbound_pick' && cmd.orderId) {
          const {
            updatedTargetOrder,
            stagedPallet,
            fromLoc,
            isPartial,
            remainingQty,
          } = applyOutboundPickToPalletsAndOrder(
            cmd.orderId,
            cmd.palletId,
            cmd.pickQty,
            cmd.fromSlot,
            'Xe nâng 3D'
          );

          if (activeTabRef.current === 'warehouse') {
            const hasRemainingOutboundPick = remainingQueue.some(
              (m) => m.kind === 'outbound' && m.source === 'outbound_pick'
            );
            if (!hasRemainingOutboundPick) {
              const allPicked =
                !!updatedTargetOrder &&
                updatedTargetOrder.allocatedPalletIds.length > 0 &&
                updatedTargetOrder.allocatedPalletIds.every((id) =>
                  updatedTargetOrder!.pickedPalletIds.includes(id)
                );
              const remainingCount = updatedTargetOrder
                ? updatedTargetOrder.allocatedPalletIds.filter(
                    (id) => !updatedTargetOrder!.pickedPalletIds.includes(id)
                  ).length
                : 0;
              const pickedLabel = stagedPallet
                ? isPartial
                  ? `${stagedPallet.code} (${stagedPallet.qty} ${stagedPallet.unit}, còn ${remainingQty} ${stagedPallet.unit} trên kệ)`
                  : stagedPallet.code
                : cmd.palletCode;
              const returnText = updatedTargetOrder
                ? allPicked
                  ? `Xe nâng 3D đã lấy xong toàn bộ pallet của lệnh ${updatedTargetOrder.doCode} ra bãi xuất. Đã sẵn sàng sang bước Kiểm & đóng gói.`
                  : `Đã lấy ${pickedLabel} từ ${fromLoc} ra bãi xuất (${updatedTargetOrder.doCode}, còn ${remainingCount} pallet).`
                : `Đã lấy ${pickedLabel} từ ${fromLoc} ra bãi xuất.`;
              if (outboundReturnTimerRef.current !== null) {
                window.clearTimeout(outboundReturnTimerRef.current);
              }
              outboundReturnTimerRef.current = window.setTimeout(() => {
                outboundReturnTimerRef.current = null;
                if (activeTabRef.current !== 'warehouse') return;
                setOutboundReturnNotice({ id: cmd.id, text: returnText });
                setOutboundSubTab('picking');
                setActiveTab('outbound');
              }, 800);
            }
          }
          return;
        }

        const outDate = todayISO();
        const outLog: MovementLogEntry = {
          id: `mv_${Date.now()}`,
          time: nowStr,
          action: 'OUTBOUND',
          fromLoc: slotToLabel(cmd.fromSlot),
          toLoc: 'Xe tải xuất kho (3D)',
          actor: 'Xe nâng 3D & Xe tải',
          note: 'Xuất kho lên xe tải hoàn tất trên sơ đồ 3D',
        };
        const afterOut = currentPallets.map((p) =>
          p.id === cmd.palletId
            ? {
                ...p,
                dateOut: p.dateOut || outDate,
                slotLocked: false,
                movementHistory: [...(p.movementHistory || []), outLog],
              }
            : p
        );

        syncZoneLayout(zoneId, { basePallets: afterOut });
        return;
      }

      if (cmd.toSlot === null) return;

      // Check if destination slot is occupied -> swap
      const occupant = currentPallets.find(
        (p) =>
          p.id !== cmd.palletId &&
          !palletStatus(p).out &&
          p.slotIndex === cmd.toSlot
      );

      const moveLog: MovementLogEntry = {
        id: `mv_${Date.now()}_m`,
        time: nowStr,
        action: cmd.kind === 'inbound' ? 'PUT_AWAY' : 'RELOCATE',
        fromLoc: cmd.kind === 'inbound' ? 'Xe tải nhập kho (3D)' : slotToLabel(cmd.fromSlot),
        toLoc: slotToLabel(cmd.toSlot),
        actor: 'Xe nâng 3D',
        note: cmd.kind === 'inbound' ? 'Nhập hàng từ xe tải lên kệ 3D' : 'Điều chuyển vị trí kệ',
      };

      const isManualRelocate = cmd.kind === 'relocate';
      setPallets((prev) =>
        prev.map((p) => {
          if (p.id === cmd.palletId) {
            return {
              ...p,
              slotIndex: cmd.toSlot!,
              slotLocked: isManualRelocate ? true : p.slotLocked,
              movementHistory: [...(p.movementHistory || []), moveLog],
            };
          }
          if (occupant && p.id === occupant.id) {
            return {
              ...p,
              slotIndex: cmd.fromSlot ?? undefined,
              slotLocked: isManualRelocate ? true : p.slotLocked,
            };
          }
          return p;
        })
      );

      if (cmd.toSlot !== null && layout.total > 0) {
        const { row, col, lvl } = slotIndexToRCL(cmd.toSlot, layout);
        const lbl = locLabel(row, col, lvl, zoneId);
        setHighlightedSlot(cmd.toSlot);
        setHighlightedLabel(`${cmd.palletCode} · ${lbl}`);
      }

      if (cmd.kind === 'inbound' && cmd.source === 'putaway' && activeTabRef.current === 'warehouse') {
        const destLabel = slotToLabel(cmd.toSlot);
        const currentAsns = zonesRef.current[zoneId].asns;
        const asnStageByCode = new Map(currentAsns.map((a) => [a.asnCode, a.stage]));
        const remainingPending = currentPallets.filter((p) => {
          if (p.id === cmd.palletId || palletStatus(p).out || p.staged || p.putAwayVerified !== false) {
            return false;
          }
          if (!p.asnCode) return false;
          const st = asnStageByCode.get(p.asnCode);
          return !st || st === 'putaway_ready' || st === 'completed';
        });
        const nextPending = remainingPending[0] || null;
        const returnText = nextPending
          ? `Đã đưa ${cmd.palletCode} lên kệ ${destLabel}. Tiếp theo: ${nextPending.lpnCode || nextPending.code}`
          : 'Đã cất xong toàn bộ pallet chờ lên kệ';

        if (putAwayReturnTimerRef.current !== null) {
          window.clearTimeout(putAwayReturnTimerRef.current);
        }
        putAwayReturnTimerRef.current = window.setTimeout(() => {
          putAwayReturnTimerRef.current = null;
          if (activeTabRef.current !== 'warehouse') return;
          setPutAwayReturnNotice({ id: cmd.id, text: returnText });
          setWmsSubTab('putaway');
          setActiveTab('wms');
        }, 800);
      }
    },
    [layout, zoneId, setPallets, syncZoneLayout, applyOutboundPickToPalletsAndOrder]
  );

  const handleInstantRelocate = useCallback(
    (palletId: string, toSlot: number) => {
      const nowStr = nowLocalISO().replace('T', ' ');
      setPallets((prev) => {
        const moving = prev.find((p) => p.id === palletId);
        if (!moving) return prev;
        const currentAssigns = resolveSlotAssignments(prev, layout.total);
        const fromSlot = currentAssigns.get(palletId);

        const occupant = prev.find((p) => {
          if (p.id === palletId || palletStatus(p).out) return false;
          return currentAssigns.get(p.id) === toSlot;
        });

        const toLbl =
          layout.total > 0
            ? (() => {
                const { row, col, lvl } = slotIndexToRCL(toSlot, layout);
                return locLabel(row, col, lvl, zoneId);
              })()
            : `Slot ${toSlot}`;
        const fromLbl =
          typeof fromSlot === 'number' && layout.total > 0
            ? (() => {
                const { row, col, lvl } = slotIndexToRCL(fromSlot, layout);
                return locLabel(row, col, lvl, zoneId);
              })()
            : 'Kệ cũ';

        const log: MovementLogEntry = {
          id: `mv_${Date.now()}_drag`,
          time: nowStr,
          action: 'RELOCATE',
          fromLoc: fromLbl,
          toLoc: toLbl,
          actor: 'Kéo thả 3D',
          note: 'Điều chỉnh vị trí trực tiếp trên sơ đồ 3D',
        };

        return prev.map((p) => {
          if (p.id === palletId) {
            return {
              ...p,
              slotIndex: toSlot,
              slotLocked: true,
              movementHistory: [...(p.movementHistory || []), log],
            };
          }
          if (occupant && p.id === occupant.id) {
            return { ...p, slotIndex: fromSlot, slotLocked: true };
          }
          return p;
        });
      });

      if (layout.total > 0) {
        const pal = pallets.find((p) => p.id === palletId);
        const { row, col, lvl } = slotIndexToRCL(toSlot, layout);
        const lbl = locLabel(row, col, lvl, zoneId);
        setHighlightedSlot(toSlot);
        setHighlightedLabel(pal ? `${pal.code} · ${lbl}` : lbl);
      }
    },
    [layout, pallets, zoneId, setPallets]
  );

  const handleRelocateByLocation = useCallback(
    (palletId: string, toSlot: number) => {
      const pal = pallets.find((p) => p.id === palletId);
      if (!pal) return;
      const fromSlot = slotAssignments.get(palletId) ?? null;
      enqueueMove({
        kind: 'relocate',
        palletId: pal.id,
        palletCode: pal.code,
        palletName: pal.name,
        fromSlot,
        toSlot,
      });
    },
    [pallets, slotAssignments, enqueueMove]
  );

  const handleSelectPalletIn3D = useCallback(
    (palletId: string | null, slotIndex: number | null) => {
      setSelectedPalletId(palletId);
      if (palletId && slotIndex !== null && layout.total > 0) {
        const pal = pallets.find((p) => p.id === palletId);
        const { row, col, lvl } = slotIndexToRCL(slotIndex, layout);
        setHighlightedSlot(slotIndex);
        setHighlightedLabel(
          pal
            ? `${pal.code} · ${locLabel(row, col, lvl, zoneId)}`
            : locLabel(row, col, lvl, zoneId)
        );
      } else {
        setHighlightedSlot(null);
        setHighlightedLabel(null);
      }
    },
    [layout, pallets, zoneId]
  );

  const handleQuickInbound3D = useCallback(() => {
    const templatesByZone: Record<
      WarehouseZoneId,
      Array<{
        name: string;
        qty: number;
        unit: string;
        price: number;
        unitWeight: number;
        expiryMonths: number;
        storageType: StorageType;
      }>
    > = {
      normal: [
        {
          name: 'Nước ngọt Coca-Cola lon 330ml',
          qty: 90,
          unit: 'thùng',
          price: 185000,
          unitWeight: 8.5,
          expiryMonths: 12,
          storageType: 'normal',
        },
        {
          name: 'Mì gói Hảo Hảo Tôm Chua Cay',
          qty: 120,
          unit: 'thùng',
          price: 118000,
          unitWeight: 3.2,
          expiryMonths: 6,
          storageType: 'fragile',
        },
        {
          name: 'Dầu ăn Tường An Cooking Oil 2L',
          qty: 65,
          unit: 'thùng',
          price: 460000,
          unitWeight: 12,
          expiryMonths: 18,
          storageType: 'normal',
        },
        {
          name: 'Khăn giấy hộp Pulppy Classic',
          qty: 40,
          unit: 'thùng',
          price: 98000,
          unitWeight: 4.5,
          expiryMonths: 36,
          storageType: 'normal',
        },
      ],
      material: [
        {
          name: 'Hạt nhựa nguyên sinh PVC',
          qty: 40,
          unit: 'bao',
          price: 680000,
          unitWeight: 25,
          expiryMonths: 36,
          storageType: 'normal',
        },
        {
          name: 'Thép cuộn cán nguội Hòa Phát',
          qty: 12,
          unit: 'cuộn',
          price: 3850000,
          unitWeight: 180,
          expiryMonths: 48,
          storageType: 'normal',
        },
        {
          name: 'Gạch men ốp lát 60x60 Viglacera',
          qty: 50,
          unit: 'thùng',
          price: 195000,
          unitWeight: 22,
          expiryMonths: 60,
          storageType: 'fragile',
        },
        {
          name: 'Xi măng PCB40 Hà Tiên',
          qty: 40,
          unit: 'bao',
          price: 92000,
          unitWeight: 50,
          expiryMonths: 6,
          storageType: 'normal',
        },
      ],
      cold: [
        {
          name: 'Sữa tươi tiệt trùng TH True Milk',
          qty: 80,
          unit: 'thùng',
          price: 320000,
          unitWeight: 12,
          expiryMonths: 6,
          storageType: 'cold',
        },
        {
          name: 'Cá hồi Phi lê Na Uy (-18°C)',
          qty: 45,
          unit: 'thùng',
          price: 1650000,
          unitWeight: 10,
          expiryMonths: 12,
          storageType: 'cold',
        },
        {
          name: 'Bơ lạt Anchor New Zealand 5kg',
          qty: 30,
          unit: 'thùng',
          price: 410000,
          unitWeight: 5,
          expiryMonths: 9,
          storageType: 'cold',
        },
        {
          name: 'Kem viên Vani hộp nhỏ',
          qty: 24,
          unit: 'thùng',
          price: 110000,
          unitWeight: 4,
          expiryMonths: 18,
          storageType: 'cold',
        },
      ],
    };

    const templates = templatesByZone[zoneId];
    const tplIdx =
      (pallets.length + moveQueue.filter((m) => m.kind === 'inbound').length) % templates.length;
    const tpl = templates[tplIdx];

    const today = todayISO();
    const expDateObj = new Date(today + 'T00:00:00');
    expDateObj.setMonth(expDateObj.getMonth() + tpl.expiryMonths);
    const expiryIso = expDateObj.toISOString().slice(0, 10);

    const codePrefix = 'PL';
    let maxNum = 0;
    let maxCreatedAtMs = 0;
    for (const p of pallets) {
      const m = p.code.match(/(\d+)$/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
      if (typeof p.createdAtMs === 'number' && p.createdAtMs > maxCreatedAtMs) {
        maxCreatedAtMs = p.createdAtMs;
      }
    }
    const nextNumStr = String(maxNum + 1).padStart(4, '0');
    const code = `${codePrefix}-${nextNumStr}`;
    const lpnCode = `LPN-${codePrefix}-${nextNumStr}`;
    const createdAtMs = Math.max(Date.now(), maxCreatedAtMs + 1);
    const effGroup = deriveProductGroup(tpl.name);
    const seq = nextLotSequenceForDay(pallets, effGroup, today);
    const lotNumber = generateStandardLotCode(effGroup, today, seq);
    const draftId = `pal_${createdAtMs}_${Math.random().toString(36).slice(2, 6)}`;
    const draftPal: PalletRecord = {
      id: draftId,
      code,
      createdAtMs,
      category: defaultCategoryForZone(zoneId),
      productGroup: effGroup,
      abcClass: undefined,
      lpnCode,
      lotNumber,
      mfgDate: today,
      name: tpl.name,
      dateIn: today,
      dateOut: '',
      qty: tpl.qty,
      unit: tpl.unit,
      price: tpl.price,
      unitWeight: tpl.unitWeight,
      expiry: expiryIso,
      note: '',
      receiverName: 'Thủ kho 3D',
      delivererName: 'Tài xế xe tải',
      truckPlate: '51C-688.39',
      company: 'Kho Vận 3D',
      qcStatus: 'available',
      storageType: tpl.storageType,
      putAwayVerified: true,
      movementHistory: [],
    };
    const currentPallets = zonesRef.current[zoneId].pallets;
    const previewAbc = computeAbcClassification([...currentPallets, draftPal]);
    const effAbc = previewAbc.classMap.get(draftId) || 'B';

    const targetMap = computeZoneTargetLayout([...currentPallets, draftPal], layout, zoneId);
    const targetSlot = targetMap.get(draftId) ?? null;
    if (targetSlot === null) {
      setArrangeNoticeIsWarning(true);
      setArrangeNotice('Kho đã đầy công suất, hãy xuất bớt pallet trước khi nhập thêm.');
      window.setTimeout(() => setArrangeNotice(null), 4000);
      return;
    }

    const newPal: PalletRecord = {
      ...draftPal,
      abcClass: effAbc,
      note:
        zoneMeta.rule === 'LIFO'
          ? 'Nhập tự động 3D theo nguyên tắc LIFO (nặng dưới, nhẹ trên)'
          : `Nhập tự động 3D theo nguyên tắc ${zoneMeta.rule} (tầng nhóm ${effAbc})`,
      slotIndex: targetSlot,
    };

    const existingIds = new Set(currentPallets.map((p) => p.id));
    const { row, col, lvl } = slotIndexToRCL(targetSlot, layout);
    const locStr = locLabel(row, col, lvl, zoneId);
    if (AUTO_SYNC_ZONE_LAYOUT) {
      syncZoneLayout(zoneId, {
        basePallets: [...currentPallets, newPal],
        countOnlyIds: existingIds,
        noticePrefix: `Nhập hàng ${newPal.code} (${newPal.name}) theo ${zoneMeta.rule} → ${locStr}.`,
        durationMs: 4500,
      });
    } else {
      setPallets((prev) => [...prev, newPal]);
      setArrangeNoticeIsWarning(false);
      setArrangeNotice(`Nhập hàng ${newPal.code} (${newPal.name}) theo ${zoneMeta.rule} → ${locStr}.`);
      window.setTimeout(() => setArrangeNotice(null), 4000);
    }
    enqueueMove({
      kind: 'inbound',
      palletId: newPal.id,
      palletCode: newPal.code,
      palletName: newPal.name,
      fromSlot: null,
      toSlot: targetSlot,
    });
    setSelectedPalletId(newPal.id);
    setHighlightedSlot(targetSlot);
    setHighlightedLabel(`${newPal.code} · ${locStr}`);
  }, [moveQueue, zoneId, pallets, layout, zoneMeta.rule, setPallets, syncZoneLayout, enqueueMove]);

  const handleQuickOutbound3D = useCallback(() => {
    const busyPalletIds = new Set(
      moveQueue
        .filter((m) => m.kind === 'outbound' || m.kind === 'inbound')
        .map((m) => m.palletId)
    );

    // Strictly follow the zone's active rule (FIFO / LIFO / FEFO)
    const prioritized = suggestFefoFifoAllocation(pallets, zoneMeta.rule);
    const target = prioritized.find((p) => !busyPalletIds.has(p.id));

    if (!target) {
      const remainingBlocked = pallets.some(
        (p) => !palletStatus(p).out && !busyPalletIds.has(p.id)
      );
      setArrangeNotice(
        remainingBlocked
          ? `Chỉ còn pallet đang biệt trữ/hết hạn QC, không thể xuất kho theo ${zoneMeta.rule}.`
          : 'Không còn pallet khả dụng trong kho để xuất hàng.'
      );
      window.setTimeout(() => setArrangeNotice(null), 4000);
      return;
    }

    const fromSlot = slotAssignments.get(target.id);
    if (typeof fromSlot !== 'number') {
      setArrangeNotice('Không tìm thấy vị trí kệ của pallet để xuất hàng.');
      window.setTimeout(() => setArrangeNotice(null), 4000);
      return;
    }

    setSelectedPalletId(target.id);
    if (layout.total > 0) {
      const { row, col, lvl } = slotIndexToRCL(fromSlot, layout);
      const locStr = locLabel(row, col, lvl, zoneId);
      setHighlightedSlot(fromSlot);
      setHighlightedLabel(`${target.code} · ${locStr}`);
    }
    const reason =
      zoneMeta.rule === 'FEFO'
        ? `HSD ${fmtDate(target.expiry)}`
        : `Nhập ${fmtDate(target.dateIn)}`;
    setArrangeNotice(`Xuất theo ${zoneMeta.rule}: ${target.code} (${reason}).`);
    window.setTimeout(() => setArrangeNotice(null), 4000);

    enqueueMove({
      kind: 'outbound',
      palletId: target.id,
      palletCode: target.code,
      palletName: target.name,
      fromSlot,
      toSlot: null,
    });
  }, [moveQueue, pallets, zoneId, zoneMeta.rule, slotAssignments, layout, enqueueMove]);

  const handleClearRacks3D = useCallback(() => {
    const zStore = zonesRef.current[zoneId];
    const activePallets = zStore.pallets.filter((p) => !palletStatus(p).out);
    const removedCount = activePallets.length;

    setMoveQueue([]);
    setSelectedPalletId(null);
    setHighlightedSlot(null);
    setHighlightedLabel(null);
    setFocusSlotRequest(null);

    // 1. ASNs: keep only completed put-away ASNs as history; delete unfinished ASNs
    const nextAsns = zStore.asns.filter((asn) => {
      if (asn.stage === 'completed') return true;
      const createdIds = asn.createdPalletIds || [];
      const doneIds = asn.putAwayDoneIds || [];
      return createdIds.length > 0 && createdIds.every((id) => doneIds.includes(id));
    });

    // 2. Outbound orders: delete in-progress orders (draft/allocated/picking/packed/awaiting_approval); keep shipped/cancelled history
    const inProgressOrderStatuses = new Set([
      'draft',
      'allocated',
      'picking',
      'packed',
      'awaiting_approval',
    ]);
    const nextOrders = zStore.outboundOrders.filter(
      (ord) => !inProgressOrderStatuses.has(ord.status)
    );

    // 3. Cycle counts: delete unfinished sessions (any session having pending or variance_pending tasks); keep completed sessions
    const unfinishedSessionIds = new Set<string>();
    for (const cc of zStore.cycleCounts) {
      if (cc.status === 'pending' || cc.status === 'variance_pending') {
        unfinishedSessionIds.add(cc.sessionId || 'cc_lacuu');
      }
    }

    const removedPriceById = new Map<string, number>();
    for (const p of activePallets) {
      removedPriceById.set(p.id, p.price || 0);
    }

    const nextCycleCounts = zStore.cycleCounts
      .filter((cc) => !unfinishedSessionIds.has(cc.sessionId || 'cc_lacuu'))
      .map((cc) => {
        if (typeof cc.unitPrice === 'number' || !cc.palletId) return cc;
        const pPrice = removedPriceById.get(cc.palletId);
        return pPrice !== undefined ? { ...cc, unitPrice: pPrice } : cc;
      });

    const hasUnfinishedDocs =
      nextAsns.length < zStore.asns.length ||
      nextOrders.length < zStore.outboundOrders.length ||
      nextCycleCounts.length < zStore.cycleCounts.length;

    if (removedCount === 0 && moveQueue.length === 0 && !hasUnfinishedDocs) {
      setArrangeNotice(`Trên kệ ${zoneMeta.label} hiện không có kiện hàng nào.`);
      window.setTimeout(() => setArrangeNotice(null), 3500);
      return;
    }

    if (removedCount === 0 && !hasUnfinishedDocs) {
      setArrangeNotice(`Đã hủy hàng đợi di chuyển tại ${zoneMeta.label}.`);
      window.setTimeout(() => setArrangeNotice(null), 3500);
      return;
    }

    // Keep only shipped (dateOut) pallets and ioRecords as history
    const afterClear = zStore.pallets
      .map((p) => (p.staged && !palletStatus(p).out ? { ...p, staged: undefined } : p))
      .filter((p) => palletStatus(p).out);

    zonesRef.current = {
      ...zonesRef.current,
      [zoneId]: {
        ...zStore,
        cycleCounts: nextCycleCounts,
        outboundOrders: nextOrders,
        asns: nextAsns,
      },
    };

    const clearNotice = `Đã xóa sạch hàng trên kệ + dữ liệu ASN/đơn xuất/kiểm kê đang làm dở tại ${zoneMeta.label}.`;

    syncZoneLayout(zoneId, {
      basePallets: afterClear,
      noticePrefix: clearNotice,
      durationMs: 4000,
    });
  }, [moveQueue.length, zoneId, zoneMeta.label, syncZoneLayout]);

  const handleAddPallets = (
    newPallets: PalletRecord[],
    animateInbound: boolean,
    options?: { redirectToWms?: boolean }
  ) => {
    const currentPallets = zonesRef.current[zoneId].pallets;
    const allPendingPutAway =
      newPallets.length > 0 && newPallets.every((p) => p.putAwayVerified === false);
    let finalNew: PalletRecord[];

    if (allPendingPutAway) {
      const maxCreatedAtMs = currentPallets.reduce(
        (mx, p) => (typeof p.createdAtMs === 'number' && p.createdAtMs > mx ? p.createdAtMs : mx),
        0
      );
      const prepared = newPallets.map((np, idx) => ({
        ...np,
        slotIndex: undefined,
        slotLocked: false,
        putAwayVerified: false,
        createdAtMs:
          typeof np.createdAtMs === 'number'
            ? np.createdAtMs
            : Math.max(Date.now(), maxCreatedAtMs + 1) + idx,
      }));
      finalNew = prepared;
      setPallets((prev) => [...prev, ...prepared]);
    } else if (AUTO_SYNC_ZONE_LAYOUT) {
      const maxCreatedAtMs = currentPallets.reduce(
        (mx, p) => (typeof p.createdAtMs === 'number' && p.createdAtMs > mx ? p.createdAtMs : mx),
        0
      );
      const prepared = newPallets.map((np, idx) => ({
        ...np,
        createdAtMs:
          typeof np.createdAtMs === 'number'
            ? np.createdAtMs
            : Math.max(Date.now(), maxCreatedAtMs + 1) + idx,
      }));
      const existingIds = new Set(currentPallets.map((p) => p.id));
      const { pallets: syncedAll } = syncZoneLayout(zoneId, {
        basePallets: [...currentPallets, ...prepared],
        countOnlyIds: existingIds,
      });
      const newIds = new Set(prepared.map((p) => p.id));
      finalNew = syncedAll.filter((p) => newIds.has(p.id));
    } else {
      const { pallets: assignedNew, warning: batchWarning } = assignBatchPutAwaySlots(
        currentPallets,
        newPallets,
        layout,
        zoneId,
        slotAssignments
      );
      if (batchWarning) {
        setArrangeNoticeIsWarning(true);
        setArrangeNotice(batchWarning);
        window.setTimeout(() => setArrangeNotice(null), 6500);
      }
      finalNew = assignedNew;
      setPallets((prev) => [...prev, ...assignedNew]);
    }

    const inboundCommands: Omit<PalletMoveCommand, 'id'>[] = [];
    if (animateInbound && !allPendingPutAway) {
      finalNew.forEach((np) => {
        if (palletStatus(np).out) return;
        if (typeof np.slotIndex === 'number') {
          inboundCommands.push({
            kind: 'inbound',
            palletId: np.id,
            palletCode: np.code,
            palletName: np.name,
            fromSlot: null,
            toSlot: np.slotIndex,
          });
        }
      });
    }

    if (animateInbound && !allPendingPutAway && inboundCommands.length > 0) {
      inboundCommands.forEach((cmd) => enqueueMove(cmd));
      if (!options?.redirectToWms) {
        setActiveTab('warehouse');
      }
    }

    if (options?.redirectToWms && finalNew.length > 0) {
      setLastCreatedPalletBatch({
        ids: finalNew.map((p) => p.id),
        skuCode: finalNew[0]?.skuCode || finalNew[0]?.name || '',
        createdAt: Date.now(),
      });
      setWmsSubTab('asn');
      setActiveTab('wms');
    }
  };

  const handleUpdatePallet = (updated: PalletRecord) => {
    setPallets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handleDeletePallet = (id: string) => {
    setPallets((prev) => prev.filter((p) => p.id !== id));
    setAsns((prev) =>
      prev.map((a) =>
        a.createdPalletIds.includes(id) || a.putAwayDoneIds.includes(id)
          ? {
              ...a,
              createdPalletIds: a.createdPalletIds.filter((pid) => pid !== id),
              putAwayDoneIds: a.putAwayDoneIds.filter((pid) => pid !== id),
            }
          : a
      )
    );
    setLastCreatedPalletBatch((prev) => {
      if (!prev || !prev.ids.includes(id)) return prev;
      const nextIds = prev.ids.filter((pid) => pid !== id);
      return nextIds.length > 0 ? { ...prev, ids: nextIds } : null;
    });
    if (selectedPalletId === id) {
      setSelectedPalletId(null);
      setHighlightedSlot(null);
      setHighlightedLabel(null);
    }
  };

  const handleCreateIoRecord = (
    record: IoRecord,
    selectedIds: string[],
    animate3D: boolean
  ) => {
    setIoRecords((prev) => [...prev, record]);
    if (record.type === 'out' && selectedIds.length > 0) {
      const outDate = record.time ? record.time.slice(0, 10) : todayISO();
      const nowStr = nowLocalISO().replace('T', ' ');
      if (animate3D) {
        const queuedCmds: Omit<PalletMoveCommand, 'id'>[] = [];
        for (const id of selectedIds) {
          const p = pallets.find((x) => x.id === id);
          const sIdx = slotAssignments.get(id);
          if (p && typeof sIdx === 'number') {
            queuedCmds.push({
              kind: 'outbound',
              palletId: p.id,
              palletCode: p.code,
              palletName: p.name,
              fromSlot: sIdx,
              toSlot: null,
            });
          }
        }
        if (queuedCmds.length > 0) {
          queuedCmds.forEach((c) => enqueueMove(c));
          setActiveTab('warehouse');
          return;
        }
      }

      const currentPallets = zonesRef.current[zoneId].pallets;
      const afterOut = currentPallets.map((p) =>
        selectedIds.includes(p.id)
          ? {
              ...p,
              dateOut: outDate,
              slotLocked: false,
              movementHistory: [
                ...(p.movementHistory || []),
                {
                  id: `mv_${Date.now()}_io`,
                  time: nowStr,
                  action: 'OUTBOUND' as const,
                  fromLoc: 'Kệ kho',
                  toLoc: `Xe ${record.truck || record.cont || 'Xuất kho'}`,
                  actor: record.person || 'Thủ kho',
                  note: `Xuất theo ${record.strategy || zoneMeta.rule}`,
                },
              ],
            }
          : p
      );
      syncZoneLayout(zoneId, { basePallets: afterOut });
    }
  };

  // SOP-WMS-01 Workflow Handlers
  const handleAddAsn = (asn: AsnRecord) => {
    setAsns((prev) => [asn, ...prev]);
    if (asn.createdPalletIds.length > 0) {
      const linkedSet = new Set(asn.createdPalletIds);
      setPallets((prev) =>
        prev.map((p) => (linkedSet.has(p.id) ? { ...p, asnCode: asn.asnCode } : p))
      );
      setLastCreatedPalletBatch((prev) =>
        prev && prev.ids.some((id) => linkedSet.has(id)) ? null : prev
      );
    }
  };

  const handleUpdateAsn = (updated: AsnRecord) => {
    setAsns((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  };

  const handleFinalizeAsnToPallets = (
    updatedAsn: AsnRecord,
    createdPallets: PalletRecord[],
    updatedPallets?: PalletRecord[]
  ) => {
    const currentPallets = zonesRef.current[zoneId].pallets;
    setAsns((prev) => prev.map((a) => (a.id === updatedAsn.id ? updatedAsn : a)));

    const updateMap = new Map((updatedPallets || []).map((p) => [p.id, p]));
    const allStaging =
      createdPallets.every((p) => p.putAwayVerified === false) &&
      (updatedPallets || []).every((p) => p.putAwayVerified === false);

    if (allStaging) {
      const nextPallets = [
        ...currentPallets.map((p) => updateMap.get(p.id) || p),
        ...createdPallets,
      ];
      setPallets(nextPallets);
      return;
    }

    const mergedBase = currentPallets.map((p) => updateMap.get(p.id) || p);
    const { pallets: assignedPallets, warning: batchWarning } = assignBatchPutAwaySlots(
      mergedBase,
      createdPallets,
      layout,
      zoneId,
      slotAssignments
    );
    if (batchWarning) {
      setArrangeNoticeIsWarning(true);
      setArrangeNotice(batchWarning);
      window.setTimeout(() => setArrangeNotice(null), 6500);
    }
    if (AUTO_SYNC_ZONE_LAYOUT) {
      syncZoneLayout(zoneId, {
        basePallets: [...mergedBase, ...assignedPallets],
        countOnlyIds: new Set(mergedBase.map((p) => p.id)),
      });
    } else {
      setPallets([...mergedBase, ...assignedPallets]);
    }
  };

  const handleConfirmPutAway3D = (
    palletId: string,
    targetSlot: number,
    actor: string,
    lockSlot?: boolean
  ) => {
    const currentPallets = zonesRef.current[zoneId].pallets;
    const pal = currentPallets.find((p) => p.id === palletId);
    if (!pal) return;
    const nowStr = nowLocalISO().replace('T', ' ');
    const targetLabel =
      layout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(targetSlot, layout);
            return locLabel(row, col, lvl, zoneId);
          })()
        : `Slot ${targetSlot}`;

    const existingIds = new Set(currentPallets.map((p) => p.id));
    existingIds.delete(palletId);

    const updatedPallets = currentPallets.map((p) =>
      p.id === palletId
        ? {
            ...p,
            slotIndex: targetSlot,
            slotLocked: true,
            putAwayVerified: true,
            movementHistory: [
              ...(p.movementHistory || []),
              {
                id: `mv_${Date.now()}_pa`,
                time: nowStr,
                action: 'PUT_AWAY' as const,
                fromLoc: 'Bãi xe nhập / xuất',
                toLoc: targetLabel,
                actor,
                note: lockSlot
                  ? `Quét 2 lớp LPN ${p.lpnCode || p.code} & Ô kệ ${targetLabel} (Khác gợi ý · tạm khóa)`
                  : zoneMeta.rule === 'LIFO'
                  ? `Quét 2 lớp LPN ${p.lpnCode || p.code} & Ô kệ ${targetLabel} (LIFO · nặng dưới nhẹ trên · đã cố định ô)`
                  : `Quét 2 lớp LPN ${p.lpnCode || p.code} & Ô kệ ${targetLabel} (${zoneMeta.rule} · tầng ABC · đã cố định ô)`,
              },
            ],
          }
        : p
    );

    if (AUTO_SYNC_ZONE_LAYOUT) {
      syncZoneLayout(zoneId, {
        basePallets: updatedPallets,
        preserveLockIds: new Set([palletId]),
        countOnlyIds: existingIds,
      });
    } else {
      setPallets(updatedPallets);
    }

    if (pal.asnCode) {
      setAsns((prev) =>
        prev.map((a) => {
          if (a.asnCode !== pal.asnCode) return a;
          const nextDone = a.putAwayDoneIds.includes(palletId)
            ? a.putAwayDoneIds
            : [...a.putAwayDoneIds, palletId];
          const allDone =
            a.createdPalletIds.length > 0 &&
            a.createdPalletIds.every((id) => nextDone.includes(id));
          return {
            ...a,
            putAwayDoneIds: nextDone,
            stage: allDone ? 'completed' : a.stage,
          };
        })
      );
    }

    enqueueMove({
      kind: 'inbound',
      source: 'putaway',
      palletId: pal.id,
      palletCode: pal.code,
      palletName: pal.name,
      fromSlot: null,
      toSlot: targetSlot,
    });
    setHighlightedSlot(targetSlot);
    setHighlightedLabel(`${pal.code} · ${targetLabel}`);
    setSelectedPalletId(pal.id);
    setActiveTab('warehouse');
  };

  const handleAddCycleCountBatch = (
    tasks: CycleCountTask[],
    targetZoneId: WarehouseZoneId = zoneId
  ) => {
    if (tasks.length === 0) return;
    setZones((prevAll) => {
      const zStore = prevAll[targetZoneId];
      const nextAll = {
        ...prevAll,
        [targetZoneId]: {
          ...zStore,
          cycleCounts: [...tasks, ...zStore.cycleCounts],
        },
      };
      zonesRef.current = nextAll;
      return nextAll;
    });
  };

  const handleUpdateCycleCount = (
    task: CycleCountTask,
    adjustedQty?: number,
    targetZoneId?: WarehouseZoneId
  ) => {
    const effZone = targetZoneId ?? task.scopeZoneId ?? zoneId;
    setZones((prevAll) => {
      const zStore = prevAll[effZone];
      const nextCycleCounts = zStore.cycleCounts.map((c) =>
        c.id === task.id ? task : c
      );
      let nextPallets = zStore.pallets;
      if (typeof adjustedQty === 'number' && task.palletId) {
        const nowStr = nowLocalISO().replace('T', ' ');
        const modeLabel =
          task.countMode === 'full' ? 'kiểm kê toàn bộ' : 'kiểm kê luân phiên ABC';
        nextPallets = zStore.pallets.map((p) =>
          p.id === task.palletId
            ? {
                ...p,
                qty: adjustedQty,
                movementHistory: [
                  ...(p.movementHistory || []),
                  {
                    id: `mv_${Date.now()}_cc`,
                    time: nowStr,
                    action: 'CYCLE_COUNT',
                    fromLoc: task.locationCode,
                    toLoc: task.locationCode,
                    actor: 'Quản lý kho (Phê duyệt)',
                    note: `Điều chỉnh tồn từ ${task.bookQty} → ${adjustedQty} ${p.unit} sau ${modeLabel}`,
                  },
                ],
              }
            : p
        );
      }
      const nextAll = {
        ...prevAll,
        [effZone]: {
          ...zStore,
          cycleCounts: nextCycleCounts,
          pallets: nextPallets,
        },
      };
      zonesRef.current = nextAll;
      return nextAll;
    });
  };

  // Outbound Workflow Handlers (Quy trình xuất)
  const handleAddOutboundOrder = (order: OutboundOrder) => {
    setOutboundOrders((prev) => [order, ...prev]);
  };

  const handleUpdateOutboundOrder = (updated: OutboundOrder) => {
    setOutboundOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
  };

  const handleDispatchOutboundPick = (orderId: string, palletIds: string[]) => {
    if (palletIds.length === 0) return;
    const zStore = zonesRef.current[zoneId];
    const currentPallets = zStore.pallets;
    const targetOrder = zStore.outboundOrders.find((o) => o.id === orderId);
    const currentAssigns = resolveSlotAssignments(currentPallets, layout.total);
    const busyIds = new Set(
      moveQueueRef.current
        .filter((m) => m.kind === 'outbound' || m.kind === 'inbound')
        .map((m) => m.palletId)
    );

    const cmds: Omit<PalletMoveCommand, 'id'>[] = [];
    for (const pid of palletIds) {
      if (busyIds.has(pid)) continue;
      const pal = currentPallets.find((p) => p.id === pid);
      if (!pal || palletStatus(pal).out || pal.staged) continue;
      const sIdx = currentAssigns.get(pid);
      if (typeof sIdx !== 'number') continue;
      const pickQty = targetOrder?.pickQtyByPallet?.[pid] ?? pal.qty;
      cmds.push({
        kind: 'outbound',
        source: 'outbound_pick',
        orderId,
        pickQty,
        palletId: pal.id,
        palletCode: pal.code,
        palletName: pal.name,
        fromSlot: sIdx,
        toSlot: null,
      });
    }

    if (cmds.length === 0) {
      setArrangeNoticeIsWarning(true);
      setArrangeNotice('Không tìm thấy pallet đang trên kệ để điều xe nâng lấy hàng.');
      window.setTimeout(() => setArrangeNotice(null), 4000);
      return;
    }

    cmds.forEach((cmd) => enqueueMove(cmd));
    const first = cmds[0];
    if (first.fromSlot !== null && layout.total > 0) {
      const { row, col, lvl } = slotIndexToRCL(first.fromSlot, layout);
      setSelectedPalletId(first.palletId);
      setHighlightedSlot(first.fromSlot);
      setHighlightedLabel(`${first.palletCode} · ${locLabel(row, col, lvl, zoneId)}`);
    }
    setActiveTab('warehouse');
  };

  const handleManualPickOutboundPallet = useCallback(
    (orderId: string, palletId: string) => {
      return applyOutboundPickToPalletsAndOrder(
        orderId,
        palletId,
        undefined,
        undefined,
        'Thủ kho (PDA 2 lớp)'
      );
    },
    [applyOutboundPickToPalletsAndOrder]
  );

  const handleHandoverOutboundOrder = (handoverOrder: OutboundOrder) => {
    const zStore = zonesRef.current[zoneId];
    const nextOrders = zStore.outboundOrders.map((o) =>
      o.id === handoverOrder.id ? handoverOrder : o
    );
    const nextAll = {
      ...zonesRef.current,
      [zoneId]: {
        ...zStore,
        outboundOrders: nextOrders,
      },
    };
    zonesRef.current = nextAll;
    setZones(nextAll);
  };

  const handleApproveOutboundOrder = (
    orderId: string,
    approverName: string,
    approvalNote?: string
  ) => {
    const zStore = zonesRef.current[zoneId];
    const ord = zStore.outboundOrders.find((o) => o.id === orderId);
    if (!ord || ord.status !== 'awaiting_approval') return;

    const nowStr = nowLocalISO().replace('T', ' ');
    const outDate = todayISO();
    const packedIds =
      ord.packedPalletIds.length > 0 ? ord.packedPalletIds : ord.allocatedPalletIds;
    const orderPallets = packedIds
      .map((id) => zStore.pallets.find((p) => p.id === id))
      .filter((p): p is PalletRecord => Boolean(p));

    const palletsInfo: IoPalletSummary[] = orderPallets.map((p) => {
      const packInfo = ord.packDetails?.[p.id];
      const effQty = packInfo ? packInfo.actualQty : p.qty;
      return {
        code: p.code,
        name: p.name,
        qty: effQty,
        unit: p.unit,
        lotNumber: p.lotNumber,
        lpnCode: p.lpnCode,
        expiry: p.expiry,
        abcClass: abcResult.classMap.get(p.id),
      };
    });

    const totalVal = orderPallets.reduce((sum, p) => {
      const packInfo = ord.packDetails?.[p.id];
      const effQty = packInfo ? packInfo.actualQty : p.qty;
      return sum + effQty * (p.price || 0);
    }, 0);

    const totalWgt = orderPallets.reduce((sum, p) => {
      const packInfo = ord.packDetails?.[p.id];
      if (packInfo && Number.isFinite(packInfo.actualWeight)) return sum + packInfo.actualWeight;
      return sum + (p.qty || 0) * (p.unitWeight || 0);
    }, 0);

    const recordId = `io_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const ioRecord: IoRecord = {
      id: recordId,
      type: 'out',
      strategy: ord.strategy,
      contType: ord.contType || '',
      truck: ord.truck || '',
      cont: ord.container || '',
      seal: ord.seal || '',
      person: ord.driver || '',
      cccd: ord.cccd || '',
      time: nowLocalISO(),
      note: [
        `Lệnh ${ord.doCode} · KH: ${ord.customer}`,
        `Kế toán duyệt: ${approverName}`,
        approvalNote?.trim(),
      ]
        .filter(Boolean)
        .join(' — '),
      palletsInfo,
      totalPallets: orderPallets.length,
      totalVal,
      totalWgt,
      signature: ord.signature ?? null,
      photos: ord.photos || [],
    };

    const approvedOrder: OutboundOrder = {
      ...ord,
      status: 'shipped',
      approvedBy: approverName,
      approvedAt: nowStr,
      approvalNote: approvalNote?.trim() || undefined,
      rejectReason: undefined,
      ioRecordId: recordId,
    };

    const nextOrders = zStore.outboundOrders.map((o) =>
      o.id === ord.id ? approvedOrder : o
    );
    const nextIo = [...zStore.ioRecords, ioRecord];

    const shippedSet = new Set(packedIds);
    const currentAssigns = resolveSlotAssignments(zStore.pallets, layout.total);

    let needPalletSync = false;
    const afterOut = zStore.pallets.map((p) => {
      if (!shippedSet.has(p.id) || palletStatus(p).out) return p;
      needPalletSync = true;
      const sIdx = currentAssigns.get(p.id);
      const fromLoc = p.staged
        ? 'Bãi xuất (OUT)'
        : typeof sIdx === 'number' && layout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
            return locLabel(row, col, lvl, zoneId);
          })()
        : 'Kệ kho';
      return {
        ...p,
        dateOut: outDate,
        staged: undefined,
        slotLocked: false,
        movementHistory: [
          ...(p.movementHistory || []),
          {
            id: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            time: nowStr,
            action: 'OUTBOUND' as const,
            fromLoc,
            toLoc: `Xe ${ioRecord.truck || ioRecord.cont || 'Giao hàng'} (${ord.doCode})`,
            actor: `${ioRecord.person || 'Thủ kho'} (Duyệt: ${approverName})`,
            note: `Xuất kho theo lệnh ${ord.doCode} (${zoneMeta.rule})${approvalNote?.trim() ? ` · ${approvalNote.trim()}` : ''}`,
          },
        ],
      };
    });

    zonesRef.current = {
      ...zonesRef.current,
      [zoneId]: {
        ...zStore,
        outboundOrders: nextOrders,
        ioRecords: nextIo,
      },
    };

    if (needPalletSync) {
      syncZoneLayout(zoneId, { basePallets: afterOut });
    } else {
      setZones(zonesRef.current);
    }
  };

  const handleRejectOutboundOrder = (orderId: string, rejectReason: string) => {
    const zStore = zonesRef.current[zoneId];
    const nextOrders = zStore.outboundOrders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            status: 'packed' as const,
            rejectReason: rejectReason.trim(),
          }
        : o
    );
    const nextAll = {
      ...zonesRef.current,
      [zoneId]: {
        ...zStore,
        outboundOrders: nextOrders,
      },
    };
    zonesRef.current = nextAll;
    setZones(nextAll);
  };

  const handleLocateIn3D = (palletId: string, targetZoneId?: WarehouseZoneId) => {
    const effZone = targetZoneId ?? zoneId;
    if (effZone !== zoneId) {
      handleSwitchZone(effZone);
    }
    const zLayout = layoutsByZone[effZone];
    const zAssigns = slotAssignmentsByZone[effZone];
    const zPallets = zonesRef.current[effZone].pallets;
    const sIdx = zAssigns.get(palletId);
    const pal = zPallets.find((p) => p.id === palletId);
    setActiveTab('warehouse');
    if (typeof sIdx === 'number' && zLayout.total > 0 && pal) {
      const { row, col, lvl } = slotIndexToRCL(sIdx, zLayout);
      setSelectedPalletId(palletId);
      setHighlightedSlot(sIdx);
      setHighlightedLabel(`${pal.code} · ${locLabel(row, col, lvl, effZone)}`);
      setFocusSlotRequest({ slotIndex: sIdx, nonce: Date.now() });
    }
  };

  // Calculations for bottom KPI & Fill Bar
  const inStockCount = pallets.filter(
    (p) => !palletStatus(p).out && !p.staged && p.putAwayVerified !== false
  ).length;
  const capacity = layout.total;
  const fillRatio = capacity > 0 ? (inStockCount / capacity) * 100 : 0;
  const totalCapWeight = capacity * params.wgtPerPallet;
  const totalCapVolume = capacity * params.volPerPallet;

  const rowSummary = (() => {
    const alongDir = layout.alongLength ? 'rộng W' : 'dài L';
    const d = params.plW;
    const g = params.aisle;
    const u = Math.round(layout.spacingUsable * 100) / 100;
    const d2 = Math.round(2 * d * 100) / 100;
    if (layout.numRows === 0) {
      return `Chiều ${alongDir} khả dụng (${u}m) nhỏ hơn chiều sâu 1 pallet (${d}m) → 0 dãy.`;
    }
    if (layout.note) {
      return `Chiều ${alongDir} khả dụng = ${u}m → ${layout.note} (${layout.numRows} dãy đơn).`;
    }
    return `Chiều ${alongDir} khả dụng = ${u}m · Công thức A = floor((${u} - ${g} - 2×${d}) / (${d2} + ${g})) = ${layout.A} dãy đôi → Tổng ${layout.numRows} dãy (2 dãy đơn 2 đầu + ${layout.A} dãy đôi = ${layout.A * 2} dãy).`;
  })();

  const detailPallet = detailPalletId
    ? pallets.find((p) => p.id === detailPalletId) || null
    : null;

  return (
    <div className="min-h-screen flex flex-col bg-[#f1f5f9] text-[#0f172a]">
      {/* Top Navigation Bar (Strict 3-Zone Contract) */}
      <header className="h-14 px-6 bg-white border-b border-[#dbe3ec] flex items-center justify-between gap-8 shrink-0">
        <span className="font-display text-xl font-bold tracking-tight text-[#0f172a] whitespace-nowrap shrink-0">
          Kho Vận 3D
        </span>

        <nav className="flex items-center gap-6 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('warehouse')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'warehouse'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Sơ đồ kho 3D
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pallets')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'pallets'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Quản lý Pallet
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('wms')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'wms'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Quy trình nhập
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('outbound')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'outbound'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Quy trình xuất
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('cycle')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'cycle'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Kiểm kê
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('io')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'io'
                ? 'border-[#0f766e] text-[#0f766e]'
                : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            Nhập / Xuất kho &amp; Ký nhận
          </button>
        </nav>

        <div className="shrink-0 hidden sm:block">
          <button
            type="button"
            onClick={() =>
              setActiveTab(activeTab === 'pallets' ? 'warehouse' : 'pallets')
            }
            className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-4 py-2 rounded-lg text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {activeTab === 'pallets' ? 'Xem kho 3D' : '+ Thêm Pallet'}
          </button>
        </div>
      </header>

      {/* 3 Primary Warehouse Zone Tabs: Khu A (FIFO) · Khu B (LIFO) · Khu C (FEFO) */}
      <div className="bg-[#f8fafc] border-b border-[#dbe3ec] px-6 py-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto bg-[#e2e8f0]/70 p-1 rounded-lg">
          {ZONE_ORDER.map((zId) => {
            const meta = WAREHOUSE_ZONES[zId];
            const active = zoneId === zId;
            const zCount = zones[zId].pallets.filter(
              (p) => !p.dateOut && !p.staged && p.putAwayVerified !== false
            ).length;
            return (
              <button
                key={zId}
                type="button"
                onClick={() => handleSwitchZone(zId)}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                  active
                    ? 'bg-white text-[#0f172a] shadow-xs border border-[#dbe3ec]'
                    : 'text-[#64748b] hover:text-[#0f172a]'
                }`}
              >
                <span className="font-semibold">{meta.label}</span>
                <span
                  className={`font-mono-tabular text-[11px] ${
                    active ? 'text-[#0f766e] font-semibold' : 'text-[#64748b]'
                  }`}
                >
                  {meta.rule} · {zCount}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-tabular text-[#64748b]">
          <span>
            Nguyên tắc: <b className="text-[#0f766e]">{zoneMeta.ruleTitle}</b>
          </span>
          <span className="hidden md:inline">
            A: {abcResult.summary.A.count} ({abcResult.summary.A.valuePct.toFixed(0)}%) · B:{' '}
            {abcResult.summary.B.count} ({abcResult.summary.B.valuePct.toFixed(0)}%) · C:{' '}
            {abcResult.summary.C.count} ({abcResult.summary.C.valuePct.toFixed(0)}%)
          </span>
        </div>
      </div>

      {arrangeNotice && (
        <div
          className={`border-b px-6 py-2 text-xs font-medium ${
            arrangeNoticeIsWarning
              ? 'bg-[#fffbeb] border-[#fde68a] text-[#b45309]'
              : 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
          }`}
        >
          {arrangeNotice}
        </div>
      )}

      {/* Main Content */}
      {activeTab === 'warehouse' && (
        <div className="flex-1 flex flex-col lg:flex-row gap-4 p-4 min-h-[calc(100vh-7rem)]">
          <main className="flex-1 flex flex-col gap-4 min-w-0">
            <div className="rounded-xl overflow-hidden border border-[#dbe3ec] bg-white shadow-xs">
              <Warehouse3DViewport
                zoneId={zoneId}
                params={params}
                layout={layout}
                pallets={pallets}
                slotAssignments={slotAssignments}
                highlightedSlot={highlightedSlot}
                highlightedLabel={highlightedLabel}
                selectedPalletId={selectedPalletId}
                moveQueue={moveQueue}
                onCompleteMove={handleCompleteMove}
                onSelectPallet={handleSelectPalletIn3D}
                onEnqueueMove={enqueueMove}
                onOpenPalletDetail={(id) => setDetailPalletId(id)}
                onInstantRelocate={handleInstantRelocate}
                onQuickInbound3D={handleQuickInbound3D}
                onQuickOutbound3D={handleQuickOutbound3D}
                onClearRacks3D={handleClearRacks3D}
                focusSlotRequest={focusSlotRequest}
              />
            </div>

            {/* Primary Capacity KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl border border-[#dbe3ec] bg-white p-4 shadow-xs">
                <div className="text-[11px] font-medium text-[#64748b]">Số dãy kệ</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
                  {layout.numRows}
                </div>
                <div className="text-[11px] text-[#64748b] mt-0.5">
                  2 đầu dãy đơn, giữa dãy đôi
                </div>
              </div>
              <div className="rounded-xl border border-[#dbe3ec] bg-white p-4 shadow-xs">
                <div className="text-[11px] font-medium text-[#64748b]">Pallet / dãy kệ</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
                  {layout.perRow}
                </div>
                <div className="text-[11px] text-[#64748b] mt-0.5">
                  {layout.alongLength ? 'theo chiều dài L' : 'theo chiều rộng W'}
                </div>
              </div>
              <div className="rounded-xl border border-[#dbe3ec] bg-white p-4 shadow-xs">
                <div className="text-[11px] font-medium text-[#64748b]">Pallet theo chiều cao</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
                  {layout.levels}
                </div>
                <div className="text-[11px] text-[#64748b] mt-0.5">số tầng chất cao</div>
              </div>
              <div className="rounded-xl border border-[#dbe3ec] bg-white p-4 shadow-xs">
                <div className="text-[11px] font-medium text-[#64748b]">
                  Tổng sức chứa ({zoneMeta.label})
                </div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
                  {capacity.toLocaleString('vi-VN')}
                </div>
                <div className="font-mono-tabular text-[11px] text-[#64748b] mt-0.5">
                  {layout.numRows} × {layout.perRow} × {layout.levels}
                </div>
              </div>
            </div>

            {/* Weight, Volume & Fill Ratio Card */}
            <div className="rounded-xl border border-[#dbe3ec] bg-white p-4 shadow-xs space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-3 border-b border-[#eef2f6]">
                <div>
                  <div className="text-[11px] font-medium text-[#64748b]">
                    Tổng khối lượng chứa được
                  </div>
                  <div className="font-mono-tabular text-lg font-semibold text-[#0f172a] mt-0.5">
                    {totalCapWeight.toLocaleString('vi-VN')} kg
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-[#64748b]">
                    Tổng thể tích hàng chứa được
                  </div>
                  <div className="font-mono-tabular text-lg font-semibold text-[#0f172a] mt-0.5">
                    {totalCapVolume.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} m³
                  </div>
                </div>
                <div className="sm:text-right">
                  <div className="text-[11px] font-medium text-[#64748b]">
                    Tỷ lệ lấp đầy kho thực tế ({zoneMeta.label})
                  </div>
                  <div className="font-mono-tabular text-lg font-semibold text-[#0f766e] mt-0.5">
                    {capacity > 0
                      ? `${fillRatio.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`
                      : '—'}
                  </div>
                </div>
              </div>

              <div className="w-full h-2.5 bg-[#e2e8f0] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    fillRatio > 90
                      ? 'bg-gradient-to-r from-[#d97706] to-[#dc2626]'
                      : 'bg-gradient-to-r from-[#0284c7] to-[#0f766e]'
                  }`}
                  style={{ width: `${Math.min(100, fillRatio)}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#64748b]">
                <span>
                  {inStockCount.toLocaleString('vi-VN')} / {capacity.toLocaleString('vi-VN')} pallet
                  đang lưu kho
                </span>
                <span>{rowSummary}</span>
              </div>
            </div>
          </main>

          <WarehouseSidebar
            zoneId={zoneId}
            params={params}
            layout={layout}
            pallets={pallets}
            slotAssignments={slotAssignments}
            onUpdateParams={setParams}
            onHighlightSlot={(sIdx, lbl, palId) => {
              setHighlightedSlot(sIdx);
              setHighlightedLabel(lbl);
              setSelectedPalletId(palId);
              if (sIdx !== null) {
                setFocusSlotRequest({ slotIndex: sIdx, nonce: Date.now() });
              }
            }}
            onRelocateByLocation={handleRelocateByLocation}
          />
        </div>
      )}

      {activeTab === 'pallets' && (
        <PalletManagerTab
          zoneId={zoneId}
          pallets={pallets}
          layout={layout}
          slotAssignments={slotAssignments}
          onAddPallets={handleAddPallets}
          onUpdatePallet={handleUpdatePallet}
          onDeletePallet={handleDeletePallet}
          onOpenDetail={(id) => setDetailPalletId(id)}
          onOpenImage={(src) => setLightboxSrc(src)}
          onLocateIn3D={handleLocateIn3D}
          reservedByDoMap={reservedPalletDoMap}
        />
      )}

      {activeTab === 'wms' && (
        <WmsWorkflowTab
          zoneId={zoneId}
          pallets={pallets}
          asns={asns}
          ioRecords={ioRecords}
          layout={layout}
          slotAssignments={slotAssignments}
          subTab={wmsSubTab}
          onSubTabChange={setWmsSubTab}
          putAwayReturnNotice={putAwayReturnNotice}
          onClearPutAwayReturnNotice={clearPutAwayReturnNotice}
          recentPalletBatch={lastCreatedPalletBatch}
          onClearRecentPalletBatch={clearLastCreatedPalletBatch}
          onAddAsn={handleAddAsn}
          onUpdateAsn={handleUpdateAsn}
          onFinalizeAsnToPallets={handleFinalizeAsnToPallets}
          onConfirmPutAway3D={handleConfirmPutAway3D}
          onOpenImage={(src) => setLightboxSrc(src)}
          onLocateIn3D={handleLocateIn3D}
          onEnqueueMove={enqueueMove}
        />
      )}

      {activeTab === 'cycle' && (
        <CycleCountTab
          zones={zones}
          layoutsByZone={layoutsByZone}
          slotAssignmentsByZone={slotAssignmentsByZone}
          currentZoneId={zoneId}
          onAddCycleCountBatch={handleAddCycleCountBatch}
          onUpdateCycleCount={handleUpdateCycleCount}
          onLocateIn3D={handleLocateIn3D}
        />
      )}

      {activeTab === 'outbound' && (
        <OutboundWorkflowTab
          zoneId={zoneId}
          pallets={pallets}
          outboundOrders={outboundOrders}
          ioRecords={ioRecords}
          layout={layout}
          slotAssignments={slotAssignments}
          subTab={outboundSubTab}
          onSubTabChange={setOutboundSubTab}
          outboundReturnNotice={outboundReturnNotice}
          onClearOutboundReturnNotice={clearOutboundReturnNotice}
          onAddOutboundOrder={handleAddOutboundOrder}
          onUpdateOutboundOrder={handleUpdateOutboundOrder}
          onHandoverOutboundOrder={handleHandoverOutboundOrder}
          onApproveOutboundOrder={handleApproveOutboundOrder}
          onRejectOutboundOrder={handleRejectOutboundOrder}
          onManualPickOutboundPallet={handleManualPickOutboundPallet}
          onDispatchOutboundPick={handleDispatchOutboundPick}
          onLocateIn3D={handleLocateIn3D}
          onOpenImage={(src) => setLightboxSrc(src)}
        />
      )}

      {activeTab === 'io' && (
        <IoSignatureTab
          zoneId={zoneId}
          pallets={pallets}
          ioRecords={ioRecords}
          onCreateIoRecord={handleCreateIoRecord}
          onDeleteIoRecord={(id) =>
            setIoRecords((prev) => prev.filter((r) => r.id !== id))
          }
          onOpenImage={(src) => setLightboxSrc(src)}
        />
      )}

      {/* Modals */}
      <ImageLightboxModal src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      <PalletDetailModal
        zoneId={zoneId}
        pallet={detailPallet}
        layout={layout}
        slotAssignments={slotAssignments}
        abcResult={abcResult}
        onClose={() => setDetailPalletId(null)}
        onOpenImage={(src) => setLightboxSrc(src)}
        onLocateIn3D={handleLocateIn3D}
      />
    </div>
  );
}
