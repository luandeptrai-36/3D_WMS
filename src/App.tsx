import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AsnRecord,
  CycleCountTask,
  IoRecord,
  MovementLogEntry,
  PalletMoveCommand,
  PalletRecord,
  WarehouseParams,
  WarehouseZoneId,
} from './types/warehouse';
import {
  DEFAULT_PARAMS,
  WAREHOUSE_ZONES,
  arrangeWarehouseSlots,
  computeAbcClassification,
  computeLayout,
  createInitialAsnsForZone,
  createInitialCycleCountsForZone,
  createInitialPalletsForZone,
  locLabel,
  nowLocalISO,
  palletStatus,
  resolveSlotAssignments,
  slotIndexToRCL,
  todayISO,
} from './utils/warehouseMath';
import { WarehouseSidebar } from './components/WarehouseSidebar';
import { Warehouse3DViewport } from './components/Warehouse3DViewport';
import { PalletManagerTab } from './components/PalletManagerTab';
import { WmsWorkflowTab } from './components/WmsWorkflowTab';
import { IoSignatureTab } from './components/IoSignatureTab';
import { ImageLightboxModal, PalletDetailModal } from './components/Modals';
import { Layers } from 'lucide-react';

type ActiveTab = 'warehouse' | 'pallets' | 'wms' | 'io';

interface ZoneStore {
  params: WarehouseParams;
  pallets: PalletRecord[];
  ioRecords: IoRecord[];
  asns: AsnRecord[];
  cycleCounts: CycleCountTask[];
}

const ZONE_ORDER: WarehouseZoneId[] = ['normal', 'material', 'cold'];
const STORAGE_KEY_V2 = 'khovand3d_zones_v2';

function createDefaultZoneStore(zoneId: WarehouseZoneId): ZoneStore {
  return {
    params: { ...DEFAULT_PARAMS },
    pallets: createInitialPalletsForZone(zoneId),
    ioRecords: [],
    asns: createInitialAsnsForZone(zoneId),
    cycleCounts: createInitialCycleCountsForZone(zoneId),
  };
}

function loadAllZones(): Record<WarehouseZoneId, ZoneStore> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_V2);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<WarehouseZoneId, ZoneStore>>;
      return {
        normal: parsed.normal || createDefaultZoneStore('normal'),
        material: parsed.material || createDefaultZoneStore('material'),
        cold: parsed.cold || createDefaultZoneStore('cold'),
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
  const [zones, setZones] = useState<Record<WarehouseZoneId, ZoneStore>>(loadAllZones);

  const [highlightedSlot, setHighlightedSlot] = useState<number | null>(null);
  const [highlightedLabel, setHighlightedLabel] = useState<string | null>(null);
  const [selectedPalletId, setSelectedPalletId] = useState<string | null>(null);
  const [moveQueue, setMoveQueue] = useState<PalletMoveCommand[]>([]);

  const [detailPalletId, setDetailPalletId] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [arrangeNotice, setArrangeNotice] = useState<string | null>(null);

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

  const handleSwitchZone = (nextZone: WarehouseZoneId) => {
    setZoneId(nextZone);
    setHighlightedSlot(null);
    setHighlightedLabel(null);
    setSelectedPalletId(null);
    setMoveQueue([]);
    setDetailPalletId(null);
    setArrangeNotice(null);
  };

  const layout = useMemo(() => computeLayout(params), [params]);

  const slotAssignments = useMemo(
    () => resolveSlotAssignments(pallets, layout.total),
    [pallets, layout.total]
  );

  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const handleAutoArrangeAbc = useCallback(() => {
    setPallets((prev) => arrangeWarehouseSlots(prev, layout, zoneId));
    setHighlightedSlot(null);
    setHighlightedLabel(null);
    setArrangeNotice(
      `Đã sắp xếp lại toàn bộ vị trí 3D tại ${zoneMeta.label} theo nguyên tắc ${zoneMeta.rule} + ABC (80/20).`
    );
    window.setTimeout(() => setArrangeNotice(null), 4500);
  }, [layout, zoneId, zoneMeta.label, zoneMeta.rule, setPallets]);

  const enqueueMove = useCallback((cmd: Omit<PalletMoveCommand, 'id'>) => {
    setMoveQueue((prev) => [
      ...prev,
      { ...cmd, id: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
    ]);
  }, []);

  const handleCompleteMove = useCallback(
    (cmd: PalletMoveCommand) => {
      setMoveQueue((prev) => prev.filter((item) => item.id !== cmd.id));
      const nowStr = nowLocalISO().replace('T', ' ');

      const slotToLabel = (slotIdx: number | null) => {
        if (slotIdx === null || layout.total <= 0) return 'Dock / Staging';
        const { row, col, lvl } = slotIndexToRCL(slotIdx, layout);
        return locLabel(row, col, lvl);
      };

      setPallets((prev) => {
        if (cmd.kind === 'outbound') {
          const outDate = todayISO();
          const outLog: MovementLogEntry = {
            id: `mv_${Date.now()}`,
            time: nowStr,
            action: 'OUTBOUND',
            fromLoc: slotToLabel(cmd.fromSlot),
            toLoc: 'Cửa xuất (Outbound Dock)',
            actor: 'Xe nâng 3D',
            note: 'Xuất kho hoàn tất trên sơ đồ 3D',
          };
          return prev.map((p) =>
            p.id === cmd.palletId
              ? {
                  ...p,
                  dateOut: p.dateOut || outDate,
                  movementHistory: [...(p.movementHistory || []), outLog],
                }
              : p
          );
        }

        if (cmd.toSlot === null) return prev;

        // Check if destination slot is occupied -> swap
        const occupant = prev.find(
          (p) =>
            p.id !== cmd.palletId &&
            !palletStatus(p).out &&
            p.slotIndex === cmd.toSlot
        );

        const moveLog: MovementLogEntry = {
          id: `mv_${Date.now()}_m`,
          time: nowStr,
          action: cmd.kind === 'inbound' ? 'PUT_AWAY' : 'RELOCATE',
          fromLoc: cmd.kind === 'inbound' ? 'Staging Area' : slotToLabel(cmd.fromSlot),
          toLoc: slotToLabel(cmd.toSlot),
          actor: 'Xe nâng 3D',
          note: cmd.kind === 'inbound' ? 'Nhập kệ hoàn tất trên sơ đồ 3D' : 'Điều chuyển vị trí kệ',
        };

        return prev.map((p) => {
          if (p.id === cmd.palletId) {
            return {
              ...p,
              slotIndex: cmd.toSlot!,
              movementHistory: [...(p.movementHistory || []), moveLog],
            };
          }
          if (occupant && p.id === occupant.id) {
            return { ...p, slotIndex: cmd.fromSlot ?? undefined };
          }
          return p;
        });
      });

      if (cmd.toSlot !== null && layout.total > 0) {
        const { row, col, lvl } = slotIndexToRCL(cmd.toSlot, layout);
        const lbl = locLabel(row, col, lvl);
        setHighlightedSlot(cmd.toSlot);
        setHighlightedLabel(`${cmd.palletCode} · ${lbl}`);
      }
    },
    [layout, setPallets]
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
                return locLabel(row, col, lvl);
              })()
            : `Slot ${toSlot}`;
        const fromLbl =
          typeof fromSlot === 'number' && layout.total > 0
            ? (() => {
                const { row, col, lvl } = slotIndexToRCL(fromSlot, layout);
                return locLabel(row, col, lvl);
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
              movementHistory: [...(p.movementHistory || []), log],
            };
          }
          if (occupant && p.id === occupant.id) return { ...p, slotIndex: fromSlot };
          return p;
        });
      });

      if (layout.total > 0) {
        const pal = pallets.find((p) => p.id === palletId);
        const { row, col, lvl } = slotIndexToRCL(toSlot, layout);
        const lbl = locLabel(row, col, lvl);
        setHighlightedSlot(toSlot);
        setHighlightedLabel(pal ? `${pal.code} · ${lbl}` : lbl);
      }
    },
    [layout, pallets, setPallets]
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
          pal ? `${pal.code} · ${locLabel(row, col, lvl)}` : locLabel(row, col, lvl)
        );
      } else if (!palletId) {
        setHighlightedSlot(null);
        setHighlightedLabel(null);
      }
    },
    [layout, pallets]
  );

  const handleAddPallets = (newPallets: PalletRecord[], animateInbound: boolean) => {
    const used = new Set(slotAssignments.values());
    const assignedNew: PalletRecord[] = [];
    const inboundCommands: Omit<PalletMoveCommand, 'id'>[] = [];
    let cursor = 0;

    for (const np of newPallets) {
      if (palletStatus(np).out) {
        assignedNew.push(np);
        continue;
      }
      while (used.has(cursor) && cursor < layout.total) cursor++;
      const targetSlot = cursor < layout.total ? cursor : undefined;
      if (targetSlot !== undefined) {
        used.add(targetSlot);
        if (animateInbound) {
          inboundCommands.push({
            kind: 'inbound',
            palletId: np.id,
            palletCode: np.code,
            palletName: np.name,
            fromSlot: null,
            toSlot: targetSlot,
          });
        }
      }
      assignedNew.push({ ...np, slotIndex: targetSlot });
    }

    setPallets((prev) => [...prev, ...assignedNew]);
    if (animateInbound && inboundCommands.length > 0) {
      inboundCommands.forEach((cmd) => enqueueMove(cmd));
      setActiveTab('warehouse');
    }
  };

  const handleUpdatePallet = (updated: PalletRecord) => {
    setPallets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handleDeletePallet = (id: string) => {
    setPallets((prev) => prev.filter((p) => p.id !== id));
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

      setPallets((prev) =>
        prev.map((p) =>
          selectedIds.includes(p.id)
            ? {
                ...p,
                dateOut: outDate,
                movementHistory: [
                  ...(p.movementHistory || []),
                  {
                    id: `mv_${Date.now()}_io`,
                    time: nowStr,
                    action: 'OUTBOUND',
                    fromLoc: 'Kệ kho',
                    toLoc: `Xe ${record.truck || record.cont || 'Xuất kho'}`,
                    actor: record.person || 'Thủ kho',
                    note: `Xuất theo ${record.strategy || zoneMeta.rule}`,
                  },
                ],
              }
            : p
        )
      );
    }
  };

  // SOP-WMS-01 Workflow Handlers
  const handleAddAsn = (asn: AsnRecord) => {
    setAsns((prev) => [asn, ...prev]);
  };

  const handleUpdateAsn = (updated: AsnRecord) => {
    setAsns((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  };

  const handleFinalizeAsnToPallets = (updatedAsn: AsnRecord, createdPallets: PalletRecord[]) => {
    setAsns((prev) => prev.map((a) => (a.id === updatedAsn.id ? updatedAsn : a)));
    setPallets((prev) => [...prev, ...createdPallets]);
  };

  const handleConfirmPutAway3D = (palletId: string, targetSlot: number, actor: string) => {
    const pal = pallets.find((p) => p.id === palletId);
    if (!pal) return;
    const nowStr = nowLocalISO().replace('T', ' ');
    const targetLabel =
      layout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(targetSlot, layout);
            return locLabel(row, col, lvl);
          })()
        : `Slot ${targetSlot}`;

    setPallets((prev) =>
      prev.map((p) =>
        p.id === palletId
          ? {
              ...p,
              slotIndex: targetSlot,
              putAwayVerified: true,
              movementHistory: [
                ...(p.movementHistory || []),
                {
                  id: `mv_${Date.now()}_pa`,
                  time: nowStr,
                  action: 'PUT_AWAY',
                  fromLoc: 'Staging Area',
                  toLoc: targetLabel,
                  actor,
                  note: `Quét 2 lớp LPN ${p.lpnCode || p.code} & Ô kệ ${targetLabel} (${zoneMeta.rule} + ABC)`,
                },
              ],
            }
          : p
      )
    );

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

  const handleAddCycleCount = (task: CycleCountTask) => {
    setCycleCounts((prev) => [task, ...prev]);
  };

  const handleUpdateCycleCount = (task: CycleCountTask, adjustedQty?: number) => {
    setCycleCounts((prev) => prev.map((c) => (c.id === task.id ? task : c)));
    if (typeof adjustedQty === 'number') {
      const nowStr = nowLocalISO().replace('T', ' ');
      setPallets((prev) =>
        prev.map((p) =>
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
                    note: `Điều chỉnh tồn từ ${task.bookQty} → ${adjustedQty} ${p.unit} sau kiểm kê mù`,
                  },
                ],
              }
            : p
        )
      );
    }
  };

  const handleLocateIn3D = (palletId: string) => {
    const sIdx = slotAssignments.get(palletId);
    const pal = pallets.find((p) => p.id === palletId);
    setActiveTab('warehouse');
    if (typeof sIdx === 'number' && layout.total > 0 && pal) {
      const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
      setSelectedPalletId(palletId);
      setHighlightedSlot(sIdx);
      setHighlightedLabel(`${pal.code} · ${locLabel(row, col, lvl)}`);
    }
  };

  // Calculations for bottom KPI & Fill Bar
  const inStockCount = pallets.filter((p) => !palletStatus(p).out).length;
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
    <div className="min-h-screen flex flex-col bg-[#111417] text-[#e9e7e0]">
      {/* Top Navigation Bar (Strict 3-Zone Contract) */}
      <header className="h-14 px-5 bg-[#171b1f] border-b border-[#2d333b] flex items-center justify-between gap-8 shrink-0">
        <span className="font-display text-xl font-bold tracking-wide text-[#e9e7e0] whitespace-nowrap shrink-0">
          Kho Vận 3D
        </span>

        <nav className="flex items-center gap-6 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('warehouse')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'warehouse'
                ? 'border-[#ff7a29] text-[#ff7a29]'
                : 'border-transparent text-[#8b9098] hover:text-[#e9e7e0]'
            }`}
          >
            Sơ đồ kho 3D
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pallets')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'pallets'
                ? 'border-[#ff7a29] text-[#ff7a29]'
                : 'border-transparent text-[#8b9098] hover:text-[#e9e7e0]'
            }`}
          >
            Quản lý Pallet
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('wms')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'wms'
                ? 'border-[#ff7a29] text-[#ff7a29]'
                : 'border-transparent text-[#8b9098] hover:text-[#e9e7e0]'
            }`}
          >
            Quy trình WMS (SOP-01)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('io')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'io'
                ? 'border-[#ff7a29] text-[#ff7a29]'
                : 'border-transparent text-[#8b9098] hover:text-[#e9e7e0]'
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
            className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-4 py-2 text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            {activeTab === 'pallets' ? 'Xem kho 3D' : '+ Thêm Pallet'}
          </button>
        </div>
      </header>

      {/* 3 Primary Warehouse Zone Tabs: Kho thường (FIFO) · Kho vật liệu (LIFO) · Kho lạnh (FEFO) */}
      <div className="bg-[#14171a] border-b border-[#2d333b] px-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 overflow-x-auto">
          {ZONE_ORDER.map((zId) => {
            const meta = WAREHOUSE_ZONES[zId];
            const active = zoneId === zId;
            const zCount = zones[zId].pallets.filter((p) => !p.dateOut).length;
            return (
              <button
                key={zId}
                type="button"
                onClick={() => handleSwitchZone(zId)}
                className={`px-4 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                  active
                    ? 'border-[#ff7a29] bg-[#1a1f24] text-[#e9e7e0]'
                    : 'border-transparent text-[#8b9098] hover:text-[#e9e7e0]'
                }`}
              >
                <span className="font-semibold">{meta.label}</span>
                <span
                  className={`font-mono-tabular text-[11px] ${
                    active ? 'text-[#ff7a29]' : 'text-[#6c737d]'
                  }`}
                >
                  {meta.rule} · {zCount}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 py-1.5 text-[11px] font-mono-tabular text-[#8b9098]">
          <span>
            Nguyên tắc: <b className="text-[#ff7a29]">{zoneMeta.ruleTitle}</b>
          </span>
          <span className="hidden md:inline">
            A: {abcResult.summary.A.count} ({abcResult.summary.A.valuePct.toFixed(0)}%) · B:{' '}
            {abcResult.summary.B.count} ({abcResult.summary.B.valuePct.toFixed(0)}%) · C:{' '}
            {abcResult.summary.C.count} ({abcResult.summary.C.valuePct.toFixed(0)}%)
          </span>
          <button
            type="button"
            onClick={handleAutoArrangeAbc}
            className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] hover:border-[#ff7a29] text-[#e9e7e0] px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Layers className="w-3 h-3 text-[#ff7a29]" />
            Sắp xếp {zoneMeta.rule} + ABC
          </button>
        </div>
      </div>

      {arrangeNotice && (
        <div className="bg-[#1b241d] border-b border-[#5ca46c]/40 px-5 py-1.5 text-xs text-[#7fae7a]">
          {arrangeNotice}
        </div>
      )}

      {/* Main Content */}
      {activeTab === 'warehouse' && (
        <div className="flex-1 flex flex-col lg:flex-row min-h-[calc(100vh-6rem)]">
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
            }}
            onRelocateByLocation={handleRelocateByLocation}
            onAutoArrangeAbc={handleAutoArrangeAbc}
          />

          <main className="flex-1 flex flex-col min-w-0">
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
            />

            {/* Primary Capacity KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-[#2d333b] bg-[#171b1f] divide-y sm:divide-y-0 sm:divide-x divide-[#2d333b]">
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Số dãy kệ</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#e9e7e0] mt-1">
                  {layout.numRows}
                </div>
                <div className="text-[11px] text-[#8b9098] mt-0.5">
                  2 đầu dãy đơn, giữa dãy đôi
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Pallet / dãy kệ</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#e9e7e0] mt-1">
                  {layout.perRow}
                </div>
                <div className="text-[11px] text-[#8b9098] mt-0.5">
                  {layout.alongLength ? 'theo chiều dài L' : 'theo chiều rộng W'}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Pallet theo chiều cao</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#e9e7e0] mt-1">
                  {layout.levels}
                </div>
                <div className="text-[11px] text-[#8b9098] mt-0.5">số tầng chất cao</div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Tổng sức chứa ({zoneMeta.label})</div>
                <div className="font-mono-tabular text-2xl font-semibold text-[#ff7a29] mt-1">
                  {capacity.toLocaleString('vi-VN')}
                </div>
                <div className="font-mono-tabular text-[11px] text-[#8b9098] mt-0.5">
                  {layout.numRows} × {layout.perRow} × {layout.levels}
                </div>
              </div>
            </div>

            {/* Weight & Volume Strip */}
            <div className="grid grid-cols-2 border-t border-[#2d333b] bg-[#171b1f] divide-x divide-[#2d333b]">
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Tổng khối lượng chứa được</div>
                <div className="font-mono-tabular text-xl font-semibold text-[#ff7a29] mt-1">
                  {totalCapWeight.toLocaleString('vi-VN')} kg
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-[#8b9098]">Tổng thể tích hàng chứa được</div>
                <div className="font-mono-tabular text-xl font-semibold text-[#ff7a29] mt-1">
                  {totalCapVolume.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} m³
                </div>
              </div>
            </div>

            {/* Fill Ratio Bar & Formula */}
            <div className="border-t border-[#2d333b] bg-[#14171a] px-4 py-3 space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-medium text-[#ff7a29]">
                  Tỷ lệ lấp đầy kho thực tế ({zoneMeta.label})
                </span>
                <span className="font-mono-tabular text-lg font-semibold text-[#ff7a29]">
                  {capacity > 0
                    ? `${fillRatio.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`
                    : '—'}
                </span>
              </div>
              <div className="w-full h-2.5 bg-[#20252b] border border-[#2d333b] overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    fillRatio > 90
                      ? 'bg-gradient-to-r from-[#e8b84b] to-[#c94f4f]'
                      : 'bg-gradient-to-r from-[#4d8fb5] to-[#ff7a29]'
                  }`}
                  style={{ width: `${Math.min(100, fillRatio)}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#8b9098]">
                <span>
                  {inStockCount.toLocaleString('vi-VN')} / {capacity.toLocaleString('vi-VN')} pallet
                  đang lưu kho
                </span>
                <span>{rowSummary}</span>
              </div>
            </div>
          </main>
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
        />
      )}

      {activeTab === 'wms' && (
        <WmsWorkflowTab
          zoneId={zoneId}
          pallets={pallets}
          asns={asns}
          cycleCounts={cycleCounts}
          ioRecords={ioRecords}
          layout={layout}
          slotAssignments={slotAssignments}
          onAddAsn={handleAddAsn}
          onUpdateAsn={handleUpdateAsn}
          onFinalizeAsnToPallets={handleFinalizeAsnToPallets}
          onConfirmPutAway3D={handleConfirmPutAway3D}
          onAddCycleCount={handleAddCycleCount}
          onUpdateCycleCount={handleUpdateCycleCount}
          onOpenImage={(src) => setLightboxSrc(src)}
          onLocateIn3D={handleLocateIn3D}
          onEnqueueMove={enqueueMove}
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
        pallet={detailPallet}
        layout={layout}
        slotAssignments={slotAssignments}
        onClose={() => setDetailPalletId(null)}
        onOpenImage={(src) => setLightboxSrc(src)}
        onLocateIn3D={handleLocateIn3D}
      />
    </div>
  );
}
