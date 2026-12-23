import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  IoRecord,
  OutboundOrder,
  OutboundPackItem,
  OutboundRequestedItem,
  PalletRecord,
  UploadedFileItem,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  WAREHOUSE_ZONES,
  comparePalletsByRule,
  computeAbcClassification,
  fileToDataURLCompressed,
  fmtDate,
  fmtVND,
  locLabel,
  nowLocalISO,
  palletStatus,
  reorderOutboundPickPriority,
  slotIndexToRCL,
  suggestFefoFifoAllocation,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Box,
  CheckCircle2,
  ClipboardList,
  Eye,
  FileCheck2,
  History,
  Lock,
  MapPin,
  PackageCheck,
  Plus,
  ScanBarcode,
  ShieldAlert,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { CONTAINER_TYPES, SignaturePad, SignaturePadHandle } from './SignaturePad';
import { getCategoriesForZone, getCategoryOption } from '../utils/gs1Barcode';

const stripSkuSuffix = (sku: string) => sku.replace(/-\d+$/, '');

export type OutboundSubTab =
  | 'order'
  | 'allocate'
  | 'picking'
  | 'pack'
  | 'ship'
  | 'history';

interface ProductGroupOption {
  skuKey: string;
  skuCode?: string;
  categoryCode?: string;
  name: string;
  unit: string;
  rootCodes: string[];
  rootLabel: string;
  palletCount: number;
  totalQty: number;
}

interface DraftOrderLine {
  id: string;
  skuKey: string;
  qtyRequested: string;
  unit: string;
}

interface OutboundWorkflowTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  outboundOrders: OutboundOrder[];
  ioRecords: IoRecord[];
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  subTab?: OutboundSubTab;
  onSubTabChange?: (next: OutboundSubTab) => void;
  outboundReturnNotice?: { id: string; text: string } | null;
  onClearOutboundReturnNotice?: () => void;
  onAddOutboundOrder: (order: OutboundOrder) => void;
  onUpdateOutboundOrder: (order: OutboundOrder) => void;
  onHandoverOutboundOrder: (order: OutboundOrder) => void;
  onApproveOutboundOrder: (
    orderId: string,
    approverName: string,
    approvalNote?: string
  ) => void;
  onRejectOutboundOrder: (orderId: string, rejectReason: string) => void;
  onManualPickOutboundPallet: (
    orderId: string,
    palletId: string
  ) => {
    updatedTargetOrder?: OutboundOrder;
    stagedPallet?: PalletRecord;
    fromLoc: string;
    isPartial: boolean;
    remainingQty: number;
  } | void;
  onDispatchOutboundPick: (orderId: string, palletIds: string[]) => void;
  onLocateIn3D: (palletId: string) => void;
  onOpenImage: (src: string) => void;
}

function getPalletSkuKey(p: PalletRecord): string {
  const base = stripSkuSuffix((p.skuCode || '').trim().toUpperCase());
  return base ? `${base}|${p.name.trim().toLowerCase()}` : p.name.trim().toLowerCase();
}

function formatRootCodeLabel(codes: string[]): string {
  if (codes.length === 0) return '—';
  if (codes.length === 1) return codes[0];
  if (codes.length === 2) return `${codes[0]}, ${codes[1]}`;
  return `${codes[0]} → ${codes[codes.length - 1]}`;
}

function generateDoCode(existingOrders: OutboundOrder[]): string {
  const year = new Date().getFullYear();
  let seq = existingOrders.length + 1;
  let candidate = '';
  const used = new Set(existingOrders.map((o) => o.doCode));
  do {
    candidate = `DO-${year}-${String(seq).padStart(4, '0')}`;
    seq++;
  } while (used.has(candidate));
  return candidate;
}

const STATUS_BADGE: Record<
  OutboundOrder['status'],
  { label: string; cls: string }
> = {
  draft: {
    label: 'Nháp (Chờ phân bổ)',
    cls: 'bg-[#f1f5f9] text-[#475569] border-[#cbd5e1]',
  },
  allocated: {
    label: 'Đã phân bổ (Chờ lấy)',
    cls: 'bg-[#e0f2fe] text-[#0369a1] border-[#bae6fd]',
  },
  picking: {
    label: 'Đã lấy hàng (Chờ đóng gói)',
    cls: 'bg-[#fffbeb] text-[#b45309] border-[#fde68a]',
  },
  packed: {
    label: 'Đã đóng gói (Chờ giao xe)',
    cls: 'bg-[#ecfdf5] text-[#0f766e] border-[#a7f3d0]',
  },
  awaiting_approval: {
    label: 'Chờ giao hàng (chờ kế toán duyệt)',
    cls: 'bg-[#fef3c7] text-[#b45309] border-[#fcd34d]',
  },
  shipped: {
    label: 'Đã giao hàng',
    cls: 'bg-[#dcfce7] text-[#15803d] border-[#86efac]',
  },
  cancelled: {
    label: 'Đã hủy',
    cls: 'bg-[#fef2f2] text-[#b91c1c] border-[#fecaca]',
  },
};

export const OutboundWorkflowTab: React.FC<OutboundWorkflowTabProps> = ({
  zoneId,
  pallets,
  outboundOrders,
  ioRecords,
  layout,
  slotAssignments,
  subTab: controlledSubTab,
  onSubTabChange,
  outboundReturnNotice,
  onClearOutboundReturnNotice,
  onAddOutboundOrder,
  onUpdateOutboundOrder,
  onHandoverOutboundOrder,
  onApproveOutboundOrder,
  onRejectOutboundOrder,
  onManualPickOutboundPallet,
  onDispatchOutboundPick,
  onLocateIn3D,
  onOpenImage,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [internalSubTab, setInternalSubTab] = useState<OutboundSubTab>('order');
  const subTab = controlledSubTab ?? internalSubTab;
  const setSubTab = (next: OutboundSubTab) => {
    if (onSubTabChange) onSubTabChange(next);
    else setInternalSubTab(next);
  };

  // Active working order across steps 1-5
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);

  // Reserved pallets across ALL active outbound orders (allocated / picking / packed / awaiting_approval)
  const reservedPalletMap = useMemo(() => {
    const map = new Map<string, OutboundOrder>();
    outboundOrders.forEach((o) => {
      if (
        o.status === 'allocated' ||
        o.status === 'picking' ||
        o.status === 'packed' ||
        o.status === 'awaiting_approval'
      ) {
        o.allocatedPalletIds.forEach((pid) => {
          map.set(pid, o);
        });
      }
    });
    return map;
  }, [outboundOrders]);

  // Step 1: Create DO form state
  const [doCode, setDoCode] = useState(() => generateDoCode(outboundOrders));
  const [customer, setCustomer] = useState('');
  const [dock, setDock] = useState('Bãi xuất (OUT)');
  const [plannedTime, setPlannedTime] = useState(() => nowLocalISO());
  const [note, setNote] = useState('');
  const [draftLines, setDraftLines] = useState<DraftOrderLine[]>([
    { id: 'line_1', skuKey: '', qtyRequested: '50', unit: 'thùng' },
  ]);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [step1Msg, setStep1Msg] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 2: Allocation working selection & exact pick quantities
  const [allocDraftIds, setAllocDraftIds] = useState<string[]>([]);
  const [allocPickQtys, setAllocPickQtys] = useState<Record<string, number>>({});
  const [allocMsg, setAllocMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const lastAllocOrderKeyRef = useRef<string | null>(null);

  // Step 3: Picking manual 2-layer scan
  const [pickTargetId, setPickTargetId] = useState<string>('');
  const [pickScanLpn, setPickScanLpn] = useState('');
  const [pickScanSlot, setPickScanSlot] = useState('');
  const [pickFeedback, setPickFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const [pickLpnFlash, setPickLpnFlash] = useState(false);
  const [pickSlotFlash, setPickSlotFlash] = useState(false);
  const [pickLpnScanned, setPickLpnScanned] = useState(false);
  const [pickSlotScanned, setPickSlotScanned] = useState(false);
  const pickLpnInputRef = useRef<HTMLInputElement | null>(null);
  const pickSlotInputRef = useRef<HTMLInputElement | null>(null);
  const pickLpnFlashTimerRef = useRef<number | null>(null);
  const pickSlotFlashTimerRef = useRef<number | null>(null);

  // Step 4: QC & Packing state (local edits synced to order on confirm)
  const [packEdits, setPackEdits] = useState<Record<string, OutboundPackItem>>({});
  const [packScanInputs, setPackScanInputs] = useState<Record<string, string>>({});
  const [packFeedback, setPackFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 5: Ship & E-Signature state
  const [shipContType, setShipContType] = useState(
    zoneId === 'cold' ? 'Container Lạnh (Reefer)' : CONTAINER_TYPES[0].value
  );
  const [shipTruck, setShipTruck] = useState('');
  const [shipContainer, setShipContainer] = useState('');
  const [shipSeal, setShipSeal] = useState('');
  const [shipDriver, setShipDriver] = useState('');
  const [shipCccd, setShipCccd] = useState('');
  const [shipNote, setShipNote] = useState('');
  const [shipPhotos, setShipPhotos] = useState<UploadedFileItem[]>([]);
  const [shipFeedback, setShipFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const sigPadRef = useRef<SignaturePadHandle | null>(null);

  // Step 6: History, Accounting Approval & Slip preview modal
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | OutboundOrder['status']>('all');
  const [previewOrderId, setPreviewOrderId] = useState<string | null>(null);
  const [approvalOrderId, setApprovalOrderId] = useState<string | null>(null);
  const [approverName, setApproverName] = useState('');
  const [approvalNoteInput, setApprovalNoteInput] = useState('');
  const [approvalModalErr, setApprovalModalErr] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (pickLpnFlashTimerRef.current !== null) {
        window.clearTimeout(pickLpnFlashTimerRef.current);
      }
      if (pickSlotFlashTimerRef.current !== null) {
        window.clearTimeout(pickSlotFlashTimerRef.current);
      }
    };
  }, []);

  // Reset zone-bound UI state cleanly on zone switch
  useEffect(() => {
    setDock('Bãi xuất (OUT)');
    setDoCode(generateDoCode(outboundOrders));
    setDraftLines([{ id: `line_${Date.now()}`, skuKey: '', qtyRequested: '50', unit: 'thùng' }]);
    setCategoryFilter('all');
    setStep1Msg(null);
    setAllocPickQtys({});
    setAllocMsg(null);
    setPickScanLpn('');
    setPickScanSlot('');
    setPickLpnFlash(false);
    setPickSlotFlash(false);
    setPickLpnScanned(false);
    setPickSlotScanned(false);
    setPickFeedback(null);
    setPackFeedback(null);
    setShipFeedback(null);
    setApprovalOrderId(null);
    setApproverName('');
    setApprovalNoteInput('');
    setApprovalModalErr(null);
    setShipContType(zoneId === 'cold' ? 'Container Lạnh (Reefer)' : CONTAINER_TYPES[0].value);
    setActiveOrderId(outboundOrders.find((o) => o.status !== 'shipped' && o.status !== 'cancelled')?.id ?? null);
    lastAllocOrderKeyRef.current = null;
  }, [zoneId]);

  // Eligible in-stock pallets for Step 1 dropdown (unshipped, put-away verified, QC available, not reserved)
  const productOptions = useMemo<ProductGroupOption[]>(() => {
    const byKey = new Map<string, PalletRecord[]>();
    pallets.forEach((p) => {
      const st = palletStatus(p);
      if (st.out || p.putAwayVerified === false || st.effectiveQc !== 'available') return;
      if (reservedPalletMap.has(p.id)) return;
      const key = getPalletSkuKey(p);
      if (!key) return;
      const arr = byKey.get(key) || [];
      arr.push(p);
      byKey.set(key, arr);
    });

    const list: ProductGroupOption[] = [];
    byKey.forEach((items, skuKey) => {
      const rep = items[items.length - 1];
      const catCode = rep.category || items.find((i) => i.category)?.category;
      const rootCodes = Array.from(
        new Set(items.map((i) => i.parentBatch || i.code).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const totalQty = items.reduce((s, i) => s + (i.qty || 0), 0);
      list.push({
        skuKey,
        skuCode: rep.skuCode,
        categoryCode: catCode,
        name: rep.name,
        unit: rep.unit || 'thùng',
        rootCodes,
        rootLabel: formatRootCodeLabel(rootCodes),
        palletCount: items.length,
        totalQty,
      });
    });

    list.sort((a, b) => a.rootLabel.localeCompare(b.rootLabel, undefined, { numeric: true }));
    return list;
  }, [pallets, reservedPalletMap]);

  const zoneCategories = useMemo(() => getCategoriesForZone(zoneId), [zoneId]);

  const filteredProductOptions = useMemo(
    () =>
      categoryFilter === 'all'
        ? productOptions
        : productOptions.filter((opt) => (opt.categoryCode || '') === categoryFilter),
    [productOptions, categoryFilter]
  );

  // Orders grouped by stage for badges & selectors
  const activeOrders = useMemo(
    () => outboundOrders.filter((o) => o.status !== 'shipped' && o.status !== 'cancelled'),
    [outboundOrders]
  );

  const countStep2 = outboundOrders.filter((o) => o.status === 'draft').length;
  const countStep3 = outboundOrders.filter(
    (o) =>
      o.status === 'allocated' ||
      (o.status === 'picking' && o.pickedPalletIds.length < o.allocatedPalletIds.length)
  ).length;
  const countStep4 = outboundOrders.filter(
    (o) =>
      o.status !== 'shipped' &&
      o.status !== 'cancelled' &&
      o.status !== 'packed' &&
      o.status !== 'awaiting_approval' &&
      o.pickedPalletIds.length > 0 &&
      o.pickedPalletIds.length >= o.allocatedPalletIds.length
  ).length;
  const countStep5 = outboundOrders.filter((o) => o.status === 'packed').length;
  const countAwaitingApproval = outboundOrders.filter(
    (o) => o.status === 'awaiting_approval'
  ).length;

  const currentOrder = useMemo(() => {
    if (activeOrderId) {
      const found = outboundOrders.find((o) => o.id === activeOrderId);
      if (found) return found;
    }
    return activeOrders[0] || outboundOrders[0] || null;
  }, [activeOrderId, outboundOrders, activeOrders]);

  // Helper: compute suggested pallet IDs and exact pick quantities for an order
  const computeSuggestedAllocationForOrder = (
    order: OutboundOrder
  ): { ids: string[]; pickQtys: Record<string, number> } => {
    const orderedAll = reorderOutboundPickPriority(
      suggestFefoFifoAllocation(pallets, zoneMeta.rule)
    );
    const chosen: string[] = [];
    const chosenSet = new Set<string>();
    const pickQtys: Record<string, number> = {};

    order.requestedItems.forEach((reqItem) => {
      let acc = 0;
      for (const p of orderedAll) {
        const remainingNeeded = reqItem.qtyRequested - acc;
        if (remainingNeeded <= 0) break;
        if (chosenSet.has(p.id)) continue;
        if (p.putAwayVerified === false) continue;
        const holder = reservedPalletMap.get(p.id);
        if (holder && holder.id !== order.id) continue;
        const pKey = getPalletSkuKey(p);
        const matchesItem =
          pKey === reqItem.skuKey ||
          p.name.trim().toLowerCase() === reqItem.name.trim().toLowerCase();
        if (!matchesItem) continue;
        const take = Math.max(1, Math.min(p.qty || 0, remainingNeeded));
        chosen.push(p.id);
        chosenSet.add(p.id);
        pickQtys[p.id] = take;
        acc += take;
      }
    });

    return { ids: chosen, pickQtys };
  };

  // Sync Step 2 draft selection when switching active order
  useEffect(() => {
    if (!currentOrder) {
      setAllocDraftIds([]);
      setAllocPickQtys({});
      lastAllocOrderKeyRef.current = null;
      return;
    }
    const syncKey = `${currentOrder.id}:${currentOrder.status}:${currentOrder.allocatedPalletIds.join(',')}:${JSON.stringify(currentOrder.pickQtyByPallet || {})}`;
    if (lastAllocOrderKeyRef.current === syncKey) return;
    lastAllocOrderKeyRef.current = syncKey;

    if (currentOrder.allocatedPalletIds.length > 0) {
      setAllocDraftIds([...currentOrder.allocatedPalletIds]);
      const initQtys: Record<string, number> = {};
      currentOrder.allocatedPalletIds.forEach((pid) => {
        const pal = pallets.find((p) => p.id === pid);
        const maxQ = pal?.qty ?? 1;
        const savedQ = currentOrder.pickQtyByPallet?.[pid];
        initQtys[pid] =
          typeof savedQ === 'number' && Number.isFinite(savedQ)
            ? Math.max(1, Math.min(maxQ, Math.round(savedQ)))
            : maxQ;
      });
      setAllocPickQtys(initQtys);
    } else if (currentOrder.status === 'draft') {
      const sugg = computeSuggestedAllocationForOrder(currentOrder);
      setAllocDraftIds(sugg.ids);
      setAllocPickQtys(sugg.pickQtys);
    } else {
      setAllocDraftIds([]);
      setAllocPickQtys({});
    }
  }, [currentOrder, pallets, zoneMeta.rule, reservedPalletMap]);

  // Sync Step 4 packEdits when currentOrder changes
  useEffect(() => {
    if (!currentOrder) {
      setPackEdits({});
      return;
    }
    setPackEdits((prev) => {
      const next: Record<string, OutboundPackItem> = {};
      currentOrder.pickedPalletIds.forEach((pid) => {
        const pal = pallets.find((p) => p.id === pid);
        const existingSaved = currentOrder.packDetails?.[pid];
        const existingLocal = prev[pid];
        next[pid] = existingSaved ||
          existingLocal || {
            palletId: pid,
            lpnVerified: currentOrder.packedPalletIds.includes(pid),
            actualQty: pal?.qty ?? 0,
            actualWeight: (pal?.qty ?? 0) * (pal?.unitWeight ?? 0),
            condition: 'ok',
            note: '',
            photos: [],
          };
      });
      return next;
    });
  }, [currentOrder, pallets]);

  // Auto-select appropriate order when user opens Step 3, 4, or 5
  const pickingOrder = useMemo(() => {
    if (
      currentOrder &&
      (currentOrder.status === 'allocated' || currentOrder.status === 'picking')
    ) {
      return currentOrder;
    }
    return (
      outboundOrders.find(
        (o) =>
          o.status === 'allocated' ||
          (o.status === 'picking' && o.pickedPalletIds.length < o.allocatedPalletIds.length)
      ) ||
      outboundOrders.find((o) => o.status === 'picking') ||
      null
    );
  }, [currentOrder, outboundOrders]);

  const packOrder = useMemo(() => {
    if (
      currentOrder &&
      currentOrder.pickedPalletIds.length > 0 &&
      currentOrder.status !== 'awaiting_approval' &&
      currentOrder.status !== 'shipped' &&
      currentOrder.status !== 'cancelled'
    ) {
      return currentOrder;
    }
    return (
      outboundOrders.find(
        (o) =>
          o.pickedPalletIds.length > 0 &&
          o.status !== 'awaiting_approval' &&
          o.status !== 'shipped' &&
          o.status !== 'cancelled'
      ) || null
    );
  }, [currentOrder, outboundOrders]);

  const shipOrder = useMemo(() => {
    if (currentOrder && currentOrder.status === 'packed') return currentOrder;
    return outboundOrders.find((o) => o.status === 'packed') || null;
  }, [currentOrder, outboundOrders]);

  // Pre-fill Step 5 form if shipOrder already has handover data (e.g. rejected back from Accounting)
  useEffect(() => {
    if (!shipOrder) return;
    if (shipOrder.contType) setShipContType(shipOrder.contType);
    if (shipOrder.truck) setShipTruck(shipOrder.truck);
    if (shipOrder.container) setShipContainer(shipOrder.container);
    if (shipOrder.seal) setShipSeal(shipOrder.seal);
    if (shipOrder.driver) setShipDriver(shipOrder.driver);
    if (shipOrder.cccd) setShipCccd(shipOrder.cccd);
    if (shipOrder.photos && shipOrder.photos.length > 0) setShipPhotos(shipOrder.photos);
  }, [shipOrder?.id, shipOrder?.rejectReason]);

  // ===================== STEP 1 HANDLERS =====================
  const handleAddDraftLine = () => {
    setDraftLines((prev) => [
      ...prev,
      {
        id: `line_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        skuKey: '',
        qtyRequested: '10',
        unit: 'thùng',
      },
    ]);
  };

  const handleCreateOutboundOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer.trim()) {
      setStep1Msg({ text: 'Vui lòng nhập tên khách hàng / đơn vị nhận.', ok: false });
      return;
    }

    const validItems: OutboundRequestedItem[] = [];
    for (const line of draftLines) {
      if (!line.skuKey) continue;
      const prod = productOptions.find((o) => o.skuKey === line.skuKey);
      if (!prod) continue;
      const qtyNum = Math.max(1, Math.round(parseFloat(line.qtyRequested) || 0));
      validItems.push({
        skuKey: prod.skuKey,
        skuCode: prod.skuCode,
        name: prod.name,
        qtyRequested: qtyNum,
        unit: line.unit.trim() || prod.unit,
      });
    }

    if (validItems.length === 0) {
      setStep1Msg({ text: 'Vui lòng chọn ít nhất một sản phẩm cần xuất.', ok: false });
      return;
    }

    const effDoCode = doCode.trim() || generateDoCode(outboundOrders);
    const newOrder: OutboundOrder = {
      id: `do_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      doCode: effDoCode,
      customer: customer.trim(),
      receiverNote: '',
      dock: dock.trim() || 'Bãi xuất (OUT)',
      plannedTime: plannedTime || nowLocalISO(),
      requestedItems: validItems,
      status: 'draft',
      allocatedPalletIds: [],
      pickedPalletIds: [],
      packedPalletIds: [],
      strategy: zoneMeta.rule,
      zoneId,
      createdAt: nowLocalISO().replace('T', ' '),
      note: note.trim(),
    };

    onAddOutboundOrder(newOrder);
    setActiveOrderId(newOrder.id);
    setDoCode(generateDoCode([...outboundOrders, newOrder]));
    setCustomer('');
    setNote('');
    setDraftLines([
      { id: `line_${Date.now()}`, skuKey: '', qtyRequested: '50', unit: 'thùng' },
    ]);
    setStep1Msg({
      text: `Đã tạo lệnh xuất ${newOrder.doCode} (${validItems.length} dòng sản phẩm). Hãy chuyển sang Bước 2 để phân bổ hàng.`,
      ok: true,
    });
  };

  // ===================== STEP 2 DATA & HANDLERS =====================
  const allocationViewData = useMemo(() => {
    if (!currentOrder) {
      return {
        eligibleOrdered: [] as PalletRecord[],
        blockedOrReserved: [] as Array<{ pallet: PalletRecord; reason: string }>,
        priorityMap: new Map<string, number>(),
        warnings: [] as string[],
      };
    }

    const matchesOrderProduct = (p: PalletRecord) => {
      const pKey = getPalletSkuKey(p);
      return currentOrder.requestedItems.some(
        (req) =>
          pKey === req.skuKey ||
          p.name.trim().toLowerCase() === req.name.trim().toLowerCase()
      );
    };

    // Use suggestFefoFifoAllocation as source of truth for ordering
    const baseOrdered = reorderOutboundPickPriority(
      suggestFefoFifoAllocation(pallets, zoneMeta.rule)
    ).filter((p) => {
      if (!matchesOrderProduct(p)) return false;
      if (p.putAwayVerified === false) return false;
      const holder = reservedPalletMap.get(p.id);
      if (holder && holder.id !== currentOrder.id) return false;
      return true;
    });

    const eligibleSet = new Set(baseOrdered.map((p) => p.id));
    const priorityMap = new Map<string, number>();
    baseOrdered.forEach((p, idx) => priorityMap.set(p.id, idx + 1));

    const blockedOrReserved: Array<{ pallet: PalletRecord; reason: string }> = [];
    pallets.forEach((p) => {
      if (!matchesOrderProduct(p)) return;
      if (eligibleSet.has(p.id)) return;
      const st = palletStatus(p);
      if (st.out) return;
      let reason = '';
      if (p.putAwayVerified === false) reason = 'Chờ Put-away lên kệ';
      else if (st.expiryState === 'expired' || st.effectiveQc === 'locked')
        reason = 'Khóa hết hạn / QC Locked';
      else if (st.effectiveQc === 'quarantine') reason = 'Đang biệt trữ QC';
      else if (p.staged && p.staged.orderId !== currentOrder.id) {
        reason = `Đã giữ cho ${p.staged.doCode}`;
      } else {
        const holder = reservedPalletMap.get(p.id);
        if (holder && holder.id !== currentOrder.id) {
          reason = `Đã giữ cho ${holder.doCode}`;
        }
      }
      if (reason) blockedOrReserved.push({ pallet: p, reason });
    });

    // Rule & Quantity validation warnings
    const warnings: string[] = [];
    const selectedSet = new Set(allocDraftIds);

    currentOrder.requestedItems.forEach((req) => {
      const productCandidates = baseOrdered.filter(
        (p) =>
          getPalletSkuKey(p) === req.skuKey ||
          p.name.trim().toLowerCase() === req.name.trim().toLowerCase()
      );
      const selectedForProd = productCandidates.filter((p) => selectedSet.has(p.id));
      const selectedQty = selectedForProd.reduce(
        (s, p) => s + (allocPickQtys[p.id] ?? p.qty ?? 0),
        0
      );

      if (selectedQty < req.qtyRequested) {
        warnings.push(
          `Thiếu số lượng "${req.name}": đã chọn ${selectedQty}/${req.qtyRequested} ${req.unit}.`
        );
      }

      // Check if an earlier-priority eligible pallet was skipped while a later one was chosen
      if (selectedForProd.length > 0) {
        const lastSelectedIdx = Math.max(
          ...selectedForProd.map((sp) => productCandidates.findIndex((c) => c.id === sp.id))
        );
        const skippedEarlier = productCandidates
          .slice(0, lastSelectedIdx)
          .find((c) => !selectedSet.has(c.id));
        if (skippedEarlier) {
          const ruleWarn =
            zoneMeta.rule === 'FEFO'
              ? `Không đúng thứ tự FEFO cho "${req.name}": pallet ${skippedEarlier.code} có HSD gần hơn (${fmtDate(skippedEarlier.expiry)}) chưa được chọn.`
              : zoneMeta.rule === 'LIFO'
              ? `Không đúng thứ tự LIFO cho "${req.name}": pallet ${skippedEarlier.code} nhập mới hơn (${fmtDate(skippedEarlier.dateIn)}) chưa được chọn.`
              : `Không đúng thứ tự FIFO cho "${req.name}": pallet ${skippedEarlier.code} nhập sớm hơn (${fmtDate(skippedEarlier.dateIn)}) chưa được chọn.`;
          warnings.push(ruleWarn);
        }
      }
    });

    return {
      eligibleOrdered: baseOrdered,
      blockedOrReserved,
      priorityMap,
      warnings,
    };
  }, [currentOrder, pallets, zoneMeta.rule, reservedPalletMap, allocDraftIds, allocPickQtys]);

  const handleToggleAllocPallet = (palletId: string) => {
    setAllocMsg(null);
    if (allocDraftIds.includes(palletId)) {
      setAllocDraftIds((prev) => prev.filter((id) => id !== palletId));
      setAllocPickQtys((prev) => {
        const next = { ...prev };
        delete next[palletId];
        return next;
      });
      return;
    }

    const pal = pallets.find((p) => p.id === palletId);
    const maxQty = pal?.qty ?? 0;
    let take = maxQty;

    if (pal && currentOrder) {
      const pKey = getPalletSkuKey(pal);
      const pNameNorm = pal.name.trim().toLowerCase();
      const matchedReq = currentOrder.requestedItems.find(
        (req) => pKey === req.skuKey || pNameNorm === req.name.trim().toLowerCase()
      );
      if (matchedReq) {
        const alreadyChosenSum = allocDraftIds.reduce((sum, id) => {
          const other = pallets.find((x) => x.id === id);
          if (!other) return sum;
          const oKey = getPalletSkuKey(other);
          const oName = other.name.trim().toLowerCase();
          if (oKey === matchedReq.skuKey || oName === matchedReq.name.trim().toLowerCase()) {
            return sum + (allocPickQtys[id] ?? other.qty ?? 0);
          }
          return sum;
        }, 0);
        const remainingNeeded = matchedReq.qtyRequested - alreadyChosenSum;
        if (remainingNeeded > 0) {
          take = Math.max(1, Math.min(maxQty, remainingNeeded));
        }
      }
    }

    setAllocDraftIds((prev) => [...prev, palletId]);
    setAllocPickQtys((prev) => ({ ...prev, [palletId]: take }));
  };

  const handleUpdateAllocPickQty = (palletId: string, rawVal: string, maxQty: number) => {
    setAllocMsg(null);
    const parsed = Math.round(parseFloat(rawVal) || 0);
    const clamped = Math.max(1, Math.min(maxQty, parsed || 1));
    setAllocPickQtys((prev) => ({ ...prev, [palletId]: clamped }));
  };

  const handleConfirmAllocation = () => {
    if (!currentOrder) return;
    if (allocDraftIds.length === 0) {
      setAllocMsg({ text: 'Vui lòng chọn ít nhất 1 pallet để xác nhận phân bổ.', ok: false });
      return;
    }
    const pickQtyByPallet: Record<string, number> = {};
    allocDraftIds.forEach((pid) => {
      const pal = pallets.find((p) => p.id === pid);
      const maxQ = pal?.qty ?? 1;
      const raw = allocPickQtys[pid] ?? maxQ;
      pickQtyByPallet[pid] = Math.max(1, Math.min(maxQ, Math.round(raw)));
    });

    const nextStatus =
      currentOrder.status === 'draft' ? 'allocated' : currentOrder.status;
    onUpdateOutboundOrder({
      ...currentOrder,
      allocatedPalletIds: [...allocDraftIds],
      pickQtyByPallet,
      status: nextStatus,
    });
    setAllocMsg({
      text: `Đã xác nhận phân bổ ${allocDraftIds.length} pallet cho ${currentOrder.doCode} theo ${zoneMeta.rule}.`,
      ok: true,
    });
  };

  // ===================== STEP 3 PICKING DATA & HANDLERS =====================
  const pickingList = useMemo(() => {
    if (!pickingOrder) return [];
    const items = pickingOrder.allocatedPalletIds
      .map((pid) => {
        const pal = pallets.find((p) => p.id === pid);
        if (!pal) return null;
        const sIdx = slotAssignments.get(pid);
        const rcl =
          typeof sIdx === 'number' && layout.total > 0
            ? slotIndexToRCL(sIdx, layout)
            : null;
        const locStr = pal.staged
          ? 'Đã lấy ra bãi xuất'
          : rcl
          ? locLabel(rcl.row, rcl.col, rcl.lvl, zoneId)
          : 'Đã lấy ra bãi xuất';
        const picked = pickingOrder.pickedPalletIds.includes(pid);
        const pickQty = pickingOrder.pickQtyByPallet?.[pid] ?? pal.qty;
        return { pallet: pal, slotIdx: sIdx, rcl, locStr, picked, pickQty };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    // Sort by shortest path to dock (closest bay col, then row, then level)
    items.sort((a, b) => {
      if (a.rcl && b.rcl) {
        if (a.rcl.col !== b.rcl.col) return a.rcl.col - b.rcl.col;
        if (a.rcl.row !== b.rcl.row) return a.rcl.row - b.rcl.row;
        return a.rcl.lvl - b.rcl.lvl;
      }
      if (a.rcl) return -1;
      if (b.rcl) return 1;
      return a.pallet.code.localeCompare(b.pallet.code, undefined, { numeric: true });
    });

    return items;
  }, [pickingOrder, pallets, slotAssignments, layout, zoneId]);

  useEffect(() => {
    if (!pickingOrder) {
      setPickTargetId('');
      return;
    }
    const nextUnpicked = pickingList.find((item) => !item.picked);
    if (nextUnpicked) {
      setPickTargetId((prev) =>
        pickingList.some((x) => x.pallet.id === prev && !x.picked)
          ? prev
          : nextUnpicked.pallet.id
      );
    } else {
      setPickTargetId('');
    }
  }, [pickingOrder, pickingList]);

  const selectedPickItem = useMemo(
    () => pickingList.find((x) => x.pallet.id === pickTargetId && !x.picked) || null,
    [pickingList, pickTargetId]
  );

  const triggerSampleScanLpn = () => {
    if (!selectedPickItem) return;
    setPickScanLpn(selectedPickItem.pallet.lpnCode || selectedPickItem.pallet.code);
    setPickLpnScanned(true);
    setPickLpnFlash(true);
    setPickFeedback(null);
    if (pickLpnFlashTimerRef.current !== null) {
      window.clearTimeout(pickLpnFlashTimerRef.current);
    }
    pickLpnFlashTimerRef.current = window.setTimeout(() => {
      pickLpnFlashTimerRef.current = null;
      setPickLpnFlash(false);
    }, 400);
  };

  const triggerSampleScanSlot = () => {
    if (!selectedPickItem) return;
    setPickScanSlot(selectedPickItem.locStr);
    setPickSlotScanned(true);
    setPickSlotFlash(true);
    setPickFeedback(null);
    if (pickSlotFlashTimerRef.current !== null) {
      window.clearTimeout(pickSlotFlashTimerRef.current);
    }
    pickSlotFlashTimerRef.current = window.setTimeout(() => {
      pickSlotFlashTimerRef.current = null;
      setPickSlotFlash(false);
    }, 400);
  };

  const triggerSampleScanBoth = () => {
    if (!selectedPickItem) return;
    triggerSampleScanLpn();
    triggerSampleScanSlot();
  };

  const handleManualVerifyPick = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickingOrder) return;
    const targetItem = pickingList.find((x) => x.pallet.id === pickTargetId);
    if (!targetItem) {
      setPickFeedback({ text: 'Vui lòng chọn một pallet cần xác nhận lấy hàng.', ok: false });
      return;
    }

    const { pallet, locStr } = targetItem;
    const normLpn = pickScanLpn.trim().toUpperCase();
    const expectedLpn = (pallet.lpnCode || pallet.code).trim().toUpperCase();
    const expectedCode = pallet.code.trim().toUpperCase();
    if (!normLpn || (normLpn !== expectedLpn && normLpn !== expectedCode)) {
      setPickFeedback({
        text: `CẢNH BÁO SAI TEM LPN: Đã nhập "${pickScanLpn.trim() || 'trống'}", nhưng pallet yêu cầu là ${pallet.lpnCode || pallet.code}!`,
        ok: false,
      });
      return;
    }

    const normLoc = pickScanSlot.trim().toUpperCase();
    if (!normLoc || normLoc !== locStr.toUpperCase()) {
      setPickFeedback({
        text: `CẢNH BÁO SAI VỊ TRÍ KỆ: Đã nhập "${pickScanSlot.trim() || 'trống'}", nhưng hàng đang nằm tại ${locStr}!`,
        ok: false,
      });
      return;
    }

    const res = onManualPickOutboundPallet(pickingOrder.id, pallet.id);
    setPickScanLpn('');
    setPickScanSlot('');
    setPickLpnScanned(false);
    setPickSlotScanned(false);
    const updatedOrd = res?.updatedTargetOrder;
    const allPicked = updatedOrd
      ? updatedOrd.allocatedPalletIds.length > 0 &&
        updatedOrd.allocatedPalletIds.every((id) => updatedOrd.pickedPalletIds.includes(id))
      : pickingOrder.allocatedPalletIds.every(
          (id) => id === pallet.id || pickingOrder.pickedPalletIds.includes(id)
        );
    const splitNote =
      res?.isPartial && res.stagedPallet
        ? ` (Tách ${res.stagedPallet.code}: ${res.stagedPallet.qty} ${res.stagedPallet.unit}, còn ${res.remainingQty} ${res.stagedPallet.unit} trên kệ)`
        : '';
    setPickFeedback({
      text: allPicked
        ? `Xác nhận 2 lớp thành công (${pallet.code} tại ${locStr})${splitNote}. Đã lấy đủ tất cả pallet — sẵn sàng sang Bước 4!`
        : `Xác nhận 2 lớp thành công: ${pallet.code} tại ${locStr}${splitNote}. Hãy tiếp tục lấy pallet tiếp theo.`,
      ok: true,
    });
  };

  // ===================== STEP 4 PACKING HANDLERS =====================
  const handlePackLpnVerify = (pallet: PalletRecord) => {
    const raw = (packScanInputs[pallet.id] || '').trim().toUpperCase();
    const expectedLpn = (pallet.lpnCode || pallet.code).trim().toUpperCase();
    const expectedCode = pallet.code.trim().toUpperCase();
    if (!raw || (raw !== expectedLpn && raw !== expectedCode)) {
      setPackFeedback({
        text: `Sai mã LPN đối chiếu cho ${pallet.code}: cần ${pallet.lpnCode || pallet.code}.`,
        ok: false,
      });
      return;
    }
    setPackEdits((prev) => ({
      ...prev,
      [pallet.id]: {
        ...prev[pallet.id],
        lpnVerified: true,
      },
    }));
    setPackFeedback({
      text: `Đã đối chiếu LPN ${pallet.lpnCode || pallet.code} khớp phân bổ.`,
      ok: true,
    });
  };

  const handlePackAnomalyPhoto = async (
    e: React.ChangeEvent<HTMLInputElement>,
    palletId: string
  ) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const loaded: UploadedFileItem[] = [];
    for (const f of files) {
      try {
        loaded.push({ name: f.name, dataUrl: await fileToDataURLCompressed(f) });
      } catch {
        // ignore individual file error
      }
    }
    setPackEdits((prev) => ({
      ...prev,
      [palletId]: {
        ...prev[palletId],
        photos: [...(prev[palletId]?.photos || []), ...loaded],
      },
    }));
    e.target.value = '';
  };

  const getReplacementCandidates = (damagedPallet: PalletRecord): PalletRecord[] => {
    if (!packOrder) return [];
    const targetKey = getPalletSkuKey(damagedPallet);
    return reorderOutboundPickPriority(
      suggestFefoFifoAllocation(pallets, zoneMeta.rule)
    ).filter((cand) => {
      if (cand.id === damagedPallet.id) return false;
      if (cand.putAwayVerified === false) return false;
      if (packOrder.allocatedPalletIds.includes(cand.id)) return false;
      const holder = reservedPalletMap.get(cand.id);
      if (holder && holder.id !== packOrder.id) return false;
      return (
        getPalletSkuKey(cand) === targetKey ||
        cand.name.trim().toLowerCase() === damagedPallet.name.trim().toLowerCase()
      );
    });
  };

  const handleReplaceDamagedPallet = (damagedId: string, replacementId: string) => {
    if (!packOrder) return;
    const nextAllocated = packOrder.allocatedPalletIds.map((id) =>
      id === damagedId ? replacementId : id
    );
    const nextPicked = packOrder.pickedPalletIds.filter((id) => id !== damagedId);
    const nextPacked = packOrder.packedPalletIds.filter((id) => id !== damagedId);
    const nextPackDetails = { ...(packOrder.packDetails || {}) };
    delete nextPackDetails[damagedId];

    onUpdateOutboundOrder({
      ...packOrder,
      allocatedPalletIds: nextAllocated,
      pickedPalletIds: nextPicked,
      packedPalletIds: nextPacked,
      packDetails: nextPackDetails,
      status: 'allocated',
    });

    const repPal = pallets.find((p) => p.id === replacementId);
    setPackFeedback({
      text: `Đã thay thế pallet hư hỏng sang ${repPal?.code || replacementId}. Hãy quay lại Bước 3 để lấy pallet thay thế!`,
      ok: true,
    });
  };

  const handleConfirmPacking = () => {
    if (!packOrder) return;
    const pickedIds = packOrder.pickedPalletIds;
    if (pickedIds.length === 0) {
      setPackFeedback({ text: 'Chưa có pallet nào được lấy hàng để đóng gói.', ok: false });
      return;
    }

    const damaged = pickedIds.find((id) => packEdits[id]?.condition === 'damaged');
    if (damaged) {
      const pal = pallets.find((p) => p.id === damaged);
      setPackFeedback({
        text: `CẢNH BÁO: Pallet ${pal?.code || damaged} đang đánh dấu hư hỏng. Vui lòng chọn pallet thay thế trước khi xác nhận đóng gói!`,
        ok: false,
      });
      return;
    }

    const unverified = pickedIds.find((id) => !packEdits[id]?.lpnVerified);
    if (unverified) {
      const pal = pallets.find((p) => p.id === unverified);
      setPackFeedback({
        text: `Vui lòng quét / đối chiếu mã LPN cho pallet ${pal?.code || unverified} trước khi đóng gói.`,
        ok: false,
      });
      return;
    }

    const nextDetails: Record<string, OutboundPackItem> = {};
    pickedIds.forEach((id) => {
      if (packEdits[id]) nextDetails[id] = packEdits[id];
    });

    const allAllocatedPacked =
      packOrder.allocatedPalletIds.length > 0 &&
      packOrder.allocatedPalletIds.every((id) => pickedIds.includes(id));

    onUpdateOutboundOrder({
      ...packOrder,
      packedPalletIds: [...pickedIds],
      packDetails: nextDetails,
      status: allAllocatedPacked ? 'packed' : packOrder.status,
    });
    setPackFeedback({
      text: `Đã đóng gói ${pickedIds.length} pallet cho lệnh ${packOrder.doCode} — sẵn sàng sang Bước 5 Giao xe & ký nhận.`,
      ok: true,
    });
  };

  // ===================== STEP 5 SHIP & E-SIGN HANDLERS =====================
  const handleShipPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const loaded: UploadedFileItem[] = [];
    for (const f of files) {
      try {
        loaded.push({ name: f.name, dataUrl: await fileToDataURLCompressed(f) });
      } catch {
        // ignore
      }
    }
    setShipPhotos((prev) => [...prev, ...loaded]);
    e.target.value = '';
  };

  const handleCompleteShipping = (e: React.FormEvent) => {
    e.preventDefault();
    if (!shipOrder) {
      setShipFeedback({ text: 'Không có lệnh nào ở trạng thái Đã đóng gói để giao xe.', ok: false });
      return;
    }
    if (!shipTruck.trim() && !shipContainer.trim() && !shipSeal.trim()) {
      setShipFeedback({ text: 'Vui lòng nhập biển số xe, số container hoặc số seal.', ok: false });
      return;
    }
    if (!shipDriver.trim()) {
      setShipFeedback({ text: 'Vui lòng nhập tên tài xế / người nhận hàng.', ok: false });
      return;
    }

    const signature = sigPadRef.current?.getDataUrl() ?? shipOrder.signature ?? null;
    const anomalyPhotos: UploadedFileItem[] = [];
    Object.values(shipOrder.packDetails || {}).forEach((pd) => {
      if (pd.photos?.length) anomalyPhotos.push(...pd.photos);
    });
    const combinedPhotos = [...shipPhotos, ...anomalyPhotos];

    const handoverOrder: OutboundOrder = {
      ...shipOrder,
      status: 'awaiting_approval',
      contType: shipContType,
      truck: shipTruck.trim(),
      container: shipContainer.trim(),
      seal: shipSeal.trim(),
      driver: shipDriver.trim(),
      cccd: shipCccd.trim(),
      signature,
      photos: combinedPhotos,
      handedOverAt: nowLocalISO().replace('T', ' '),
      rejectReason: undefined,
      note: [shipOrder.note, shipNote.trim()].filter(Boolean).join(' · '),
    };

    onHandoverOutboundOrder(handoverOrder);

    setShipTruck('');
    setShipContainer('');
    setShipSeal('');
    setShipDriver('');
    setShipCccd('');
    setShipNote('');
    setShipPhotos([]);
    sigPadRef.current?.clear();
    setShipFeedback({
      text: `Đã bàn giao lệnh ${shipOrder.doCode}. Trạng thái: Chờ giao hàng - chờ kế toán duyệt. Tồn kho sẽ được trừ sau khi kế toán duyệt.`,
      ok: true,
    });
  };

  // ===================== STEP 6 HISTORY DATA =====================
  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return outboundOrders
      .slice()
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .filter((o) => {
        if (historyStatusFilter !== 'all' && o.status !== historyStatusFilter) return false;
        if (!q) return true;
        if (
          o.doCode.toLowerCase().includes(q) ||
          o.customer.toLowerCase().includes(q) ||
          (o.truck || '').toLowerCase().includes(q)
        ) {
          return true;
        }
        return o.allocatedPalletIds.some((pid) => {
          const pal = pallets.find((p) => p.id === pid);
          return (
            pal &&
            (pal.code.toLowerCase().includes(q) ||
              (pal.parentBatch || '').toLowerCase().includes(q) ||
              (pal.lpnCode || '').toLowerCase().includes(q))
          );
        });
      });
  }, [outboundOrders, historySearch, historyStatusFilter, pallets]);

  const previewOrder = previewOrderId
    ? outboundOrders.find((o) => o.id === previewOrderId) || null
    : null;
  const previewIoRecord =
    previewOrder?.ioRecordId
      ? ioRecords.find((r) => r.id === previewOrder.ioRecordId) || null
      : null;

  const getOrderTotalWeight = (ord: OutboundOrder): number | null => {
    const pids =
      ord.packedPalletIds.length > 0 ? ord.packedPalletIds : ord.allocatedPalletIds;
    if (ord.packDetails && pids.length > 0 && pids.some((pid) => Boolean(ord.packDetails?.[pid]))) {
      return pids.reduce((sum, pid) => {
        const packInfo = ord.packDetails?.[pid];
        if (packInfo && Number.isFinite(packInfo.actualWeight)) {
          return sum + packInfo.actualWeight;
        }
        const pal = pallets.find((p) => p.id === pid);
        return sum + (pal ? (pal.qty || 0) * (pal.unitWeight || 0) : 0);
      }, 0);
    }
    if (ord.ioRecordId) {
      const linkedIo = ioRecords.find((r) => r.id === ord.ioRecordId);
      if (linkedIo && Number.isFinite(linkedIo.totalWgt)) {
        return linkedIo.totalWgt;
      }
    }
    if (pids.length > 0) {
      return pids.reduce((sum, pid) => {
        const pal = pallets.find((p) => p.id === pid);
        return sum + (pal ? (pal.qty || 0) * (pal.unitWeight || 0) : 0);
      }, 0);
    }
    return null;
  };

  const getOrderProductLines = (
    ord: OutboundOrder
  ): Array<{
    name: string;
    unit: string;
    qty: number;
    qtyRequested?: number;
    isActual: boolean;
  }> => {
    if (ord.status !== 'shipped' && ord.status !== 'awaiting_approval') {
      return ord.requestedItems.map((it) => ({
        name: it.name,
        unit: it.unit,
        qty: it.qtyRequested,
        qtyRequested: it.qtyRequested,
        isActual: false,
      }));
    }

    const palletIds =
      ord.allocatedPalletIds.length > 0 ? ord.allocatedPalletIds : ord.packedPalletIds;
    const linkedIo = ord.ioRecordId
      ? ioRecords.find((r) => r.id === ord.ioRecordId) || null
      : null;

    const groups: Array<{
      skuKey: string;
      name: string;
      unit: string;
      qtyRequested?: number;
      actualQty: number;
      hasPalletData: boolean;
    }> = [];

    ord.requestedItems.forEach((req) => {
      const normKey = req.skuKey || req.name.trim().toLowerCase();
      const existing = groups.find(
        (g) =>
          g.skuKey === normKey ||
          g.name.trim().toLowerCase() === req.name.trim().toLowerCase()
      );
      if (existing) {
        existing.qtyRequested = (existing.qtyRequested || 0) + req.qtyRequested;
      } else {
        groups.push({
          skuKey: normKey,
          name: req.name,
          unit: req.unit,
          qtyRequested: req.qtyRequested,
          actualQty: 0,
          hasPalletData: false,
        });
      }
    });

    let matchedFromPallets = 0;
    palletIds.forEach((pid) => {
      const pal = pallets.find((p) => p.id === pid);
      const packInfo = ord.packDetails?.[pid];
      const effQty =
        packInfo && Number.isFinite(packInfo.actualQty)
          ? packInfo.actualQty
          : pal?.qty ?? 0;

      if (!pal) return;
      matchedFromPallets++;
      const pKey = getPalletSkuKey(pal);
      const pNameNorm = pal.name.trim().toLowerCase();
      const existing = groups.find(
        (g) => g.skuKey === pKey || g.name.trim().toLowerCase() === pNameNorm
      );
      if (existing) {
        existing.actualQty += effQty;
        existing.hasPalletData = true;
      } else {
        groups.push({
          skuKey: pKey,
          name: pal.name,
          unit: pal.unit || 'thùng',
          qtyRequested: undefined,
          actualQty: effQty,
          hasPalletData: true,
        });
      }
    });

    if (matchedFromPallets === 0 && linkedIo && linkedIo.palletsInfo.length > 0) {
      linkedIo.palletsInfo.forEach((info) => {
        const iNameNorm = info.name.trim().toLowerCase();
        const existing = groups.find((g) => g.name.trim().toLowerCase() === iNameNorm);
        if (existing) {
          existing.actualQty += info.qty || 0;
          existing.hasPalletData = true;
        } else {
          groups.push({
            skuKey: iNameNorm,
            name: info.name,
            unit: info.unit || 'thùng',
            qtyRequested: undefined,
            actualQty: info.qty || 0,
            hasPalletData: true,
          });
        }
      });
    }

    const hasAnyRealData = matchedFromPallets > 0 || (linkedIo?.palletsInfo.length ?? 0) > 0;
    return groups.map((g) => ({
      name: g.name,
      unit: g.unit,
      qty: hasAnyRealData ? g.actualQty : (g.qtyRequested ?? 0),
      qtyRequested: g.qtyRequested,
      isActual: true,
    }));
  };

  const formatOrderProductText = (ord: OutboundOrder): string => {
    return getOrderProductLines(ord)
      .map((line) => {
        const qtyStr = line.qty.toLocaleString('vi-VN');
        if (!line.isActual) {
          return `${line.name}: ${qtyStr} ${line.unit} (đặt)`;
        }
        if (line.qtyRequested !== undefined && line.qty !== line.qtyRequested) {
          return `${line.name}: ${qtyStr} ${line.unit} (đặt ${line.qtyRequested.toLocaleString('vi-VN')})`;
        }
        return `${line.name}: ${qtyStr} ${line.unit}`;
      })
      .join(', ');
  };

  const getOrderCategoryCodes = (ord: OutboundOrder): string => {
    const codes = new Set<string>();
    const pids =
      ord.allocatedPalletIds.length > 0 ? ord.allocatedPalletIds : ord.packedPalletIds;
    pids.forEach((pid) => {
      const pal = pallets.find((p) => p.id === pid);
      if (pal?.category) {
        codes.add(getCategoryOption(pal.category).code);
      }
    });
    if (codes.size === 0) {
      ord.requestedItems.forEach((req) => {
        const matched = pallets.find(
          (p) =>
            getPalletSkuKey(p) === req.skuKey ||
            p.name.trim().toLowerCase() === req.name.trim().toLowerCase()
        );
        if (matched?.category) {
          codes.add(getCategoryOption(matched.category).code);
        }
      });
    }
    return codes.size > 0 ? Array.from(codes).join(', ') : '—';
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
            Quy trình xuất kho &amp; Giao hàng — {zoneMeta.label} ({zoneMeta.rule})
          </h2>
          <p className="text-xs text-[#64748b] mt-1">
            Khởi tạo lệnh xuất (DO), phân bổ theo {zoneMeta.ruleTitle}, điều xe nâng 3D lấy hàng, kiểm &amp; đóng gói đến giao xe ký nhận điện tử.
          </p>
        </div>

        {/* Sub-navigation tabs */}
        <div className="flex flex-wrap items-center gap-1 bg-white p-1 border border-[#dbe3ec]">
          {(
            [
              ['order', '1. Lệnh xuất'],
              ['allocate', `2. Phân bổ hàng (${countStep2})`],
              ['picking', `3. Lấy hàng (Picking) (${countStep3})`],
              ['pack', `4. Kiểm & đóng gói (${countStep4})`],
              ['ship', `5. Giao xe & ký nhận (${countStep5})`],
              ['history', `6. Duyệt & Lịch sử xuất (${countAwaitingApproval})`],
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

      {/* ===================== STEP 1: LỆNH XUẤT ===================== */}
      {subTab === 'order' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleCreateOutboundOrder}
            className="lg:col-span-5 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Bước 1: Tạo lệnh xuất kho (Delivery Order)
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Mã lệnh xuất (DO)</label>
                <input
                  type="text"
                  value={doCode}
                  onChange={(e) => setDoCode(e.target.value.toUpperCase())}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Dock xuất</label>
                <input
                  type="text"
                  value={dock}
                  onChange={(e) => setDock(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] text-[#64748b] mb-1">Khách hàng / Đơn vị nhận</label>
                <input
                  type="text"
                  value={customer}
                  onChange={(e) => setCustomer(e.target.value)}
                  placeholder="VD: Hệ thống Siêu thị Co.opmart"
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Thời gian dự kiến</label>
                <input
                  type="datetime-local"
                  value={plannedTime}
                  onChange={(e) => setPlannedTime(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Ghi chú lệnh xuất</label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Yêu cầu đóng gói, giao nhận..."
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                />
              </div>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-[#e2e8f0]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0f766e]">
                  Danh sách sản phẩm cần xuất
                </span>
                <button
                  type="button"
                  onClick={handleAddDraftLine}
                  className="bg-[#f1f5f9] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 py-1 text-[11px] font-medium text-[#0f766e] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Thêm dòng sản phẩm
                </button>
              </div>

              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Phân loại</label>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                >
                  <option value="all">Tất cả phân loại</option>
                  {zoneCategories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.label}
                    </option>
                  ))}
                </select>
              </div>

              {draftLines.map((line, idx) => (
                <div
                  key={line.id}
                  className="bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#64748b]">
                      Dòng #{idx + 1}
                    </span>
                    {draftLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) => prev.filter((l) => l.id !== line.id))
                        }
                        className="text-[11px] text-[#b91c1c] hover:underline cursor-pointer"
                      >
                        Xóa dòng
                      </button>
                    )}
                  </div>
                  <select
                    value={line.skuKey}
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      const prod = productOptions.find((p) => p.skuKey === nextKey);
                      setDraftLines((prev) =>
                        prev.map((l) =>
                          l.id === line.id
                            ? {
                                ...l,
                                skuKey: nextKey,
                                unit: prod ? prod.unit : l.unit,
                              }
                            : l
                        )
                      );
                    }}
                    className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                  >
                    <option value="">-- Chọn sản phẩm đang tồn ({zoneMeta.label}) --</option>
                    {filteredProductOptions.map((opt) => (
                      <option key={opt.skuKey} value={opt.skuKey}>
                        {opt.skuCode ? `${opt.name} : ${stripSkuSuffix(opt.skuCode)}` : opt.name}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] text-[#64748b] mb-0.5">
                        Số lượng cần xuất
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={line.qtyRequested}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id ? { ...l, qtyRequested: e.target.value } : l
                            )
                          )
                        }
                        className="w-full bg-white border border-[#cbd5e1] px-2 py-1 text-xs font-mono-tabular text-[#0f172a]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#64748b] mb-0.5">Đơn vị</label>
                      <input
                        type="text"
                        value={line.unit}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id ? { ...l, unit: e.target.value } : l
                            )
                          )
                        }
                        className="w-full bg-white border border-[#cbd5e1] px-2 py-1 text-xs text-[#0f172a]"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="submit"
              className="w-full bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Tạo lệnh xuất ({zoneMeta.rule})
            </button>

            {step1Msg && (
              <div
                className={`text-xs px-3 py-2 rounded border ${
                  step1Msg.ok
                    ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                    : 'bg-[#fffbeb] border-[#fde68a] text-[#b45309]'
                }`}
              >
                <div>{step1Msg.text}</div>
                {step1Msg.ok && (
                  <button
                    type="button"
                    onClick={() => setSubTab('allocate')}
                    className="mt-1.5 inline-flex items-center gap-1 text-[#0f766e] font-semibold hover:underline cursor-pointer"
                  >
                    Sang Bước 2: Phân bổ hàng <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </form>

          {/* Active Orders List */}
          <div className="lg:col-span-7 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0f766e]">
                Danh sách lệnh xuất đang xử lý ({zoneMeta.label})
              </h3>
              <span className="text-[11px] font-mono-tabular text-[#64748b]">
                Nguyên tắc xuất: <b className="text-[#0f766e]">{zoneMeta.rule}</b>
              </span>
            </div>

            {activeOrders.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
                Chưa có lệnh xuất nào đang xử lý tại {zoneMeta.label}. Hãy tạo lệnh mới bên trái.
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeOrders.map((ord) => {
                  const selected = currentOrder?.id === ord.id;
                  const badge = STATUS_BADGE[ord.status];
                  return (
                    <div
                      key={ord.id}
                      onClick={() => setActiveOrderId(ord.id)}
                      className={`p-3.5 border rounded-lg cursor-pointer transition-colors space-y-2 ${
                        selected
                          ? 'border-[#0f766e] bg-[#f8fafc]'
                          : 'border-[#dbe3ec] bg-white hover:border-[#94a3b8]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-xs text-[#0f766e]">
                            {ord.doCode}
                          </span>
                          <span className="text-xs font-medium text-[#0f172a]">
                            {ord.customer}
                          </span>
                        </div>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>

                      <div className="text-[11px] text-[#475569] space-y-0.5">
                        {getOrderProductLines(ord).map((it, i) => (
                          <div key={i} className="font-mono-tabular">
                            • {it.name}: <b>{it.qty.toLocaleString('vi-VN')}</b> {it.unit}
                            {!it.isActual ? (
                              <span className="text-[#64748b]"> (đặt)</span>
                            ) : it.qtyRequested !== undefined && it.qty !== it.qtyRequested ? (
                              <span className="text-[#64748b]">
                                {' '}
                                (đặt {it.qtyRequested.toLocaleString('vi-VN')})
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748b] pt-1 border-t border-[#e2e8f0]">
                        <span className="font-mono-tabular">
                          Phân bổ: {ord.allocatedPalletIds.length} · Đã lấy:{' '}
                          {ord.pickedPalletIds.length} · Đóng gói: {ord.packedPalletIds.length}
                        </span>
                        <div className="flex items-center gap-2">
                          {ord.status === 'draft' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(ord.id);
                                setSubTab('allocate');
                              }}
                              className="text-[#0f766e] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              Phân bổ hàng <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                          {ord.status === 'allocated' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(ord.id);
                                setSubTab('picking');
                              }}
                              className="text-[#0284c7] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              Đi lấy hàng <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                          {ord.status === 'picking' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(ord.id);
                                setSubTab('pack');
                              }}
                              className="text-[#b45309] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              Kiểm &amp; đóng gói <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                          {ord.status === 'packed' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(ord.id);
                                setSubTab('ship');
                              }}
                              className="text-[#15803d] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              Giao xe &amp; ký nhận <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                          {ord.status === 'awaiting_approval' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveOrderId(ord.id);
                                setSubTab('history');
                              }}
                              className="text-[#b45309] font-semibold hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              Kế toán duyệt <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== STEP 2: PHÂN BỔ HÀNG ===================== */}
      {subTab === 'allocate' && (
        <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0f766e]">
                Bước 2: Phân bổ pallet xuất kho theo nguyên tắc {zoneMeta.ruleTitle}
              </h3>
              <p className="text-xs text-[#64748b] mt-0.5">
                {zoneMeta.rule === 'FEFO'
                  ? 'Ưu tiên pallet có Hạn sử dụng (HSD) gần nhất lên đầu.'
                  : zoneMeta.rule === 'LIFO'
                  ? 'Ưu tiên pallet nhập mới nhất (LIFO) xuất trước.'
                  : 'Ưu tiên pallet nhập sớm nhất (FIFO) xuất trước.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={currentOrder?.id || ''}
                onChange={(e) => {
                  setActiveOrderId(e.target.value || null);
                  setAllocMsg(null);
                }}
                className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
              >
                <option value="">-- Chọn lệnh xuất --</option>
                {outboundOrders
                  .filter(
                    (o) =>
                      o.status !== 'awaiting_approval' &&
                      o.status !== 'shipped' &&
                      o.status !== 'cancelled'
                  )
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.doCode} — {o.customer} ({STATUS_BADGE[o.status].label})
                    </option>
                  ))}
              </select>
              {currentOrder && (
                <button
                  type="button"
                  onClick={() => {
                    const sugg = computeSuggestedAllocationForOrder(currentOrder);
                    setAllocDraftIds(sugg.ids);
                    setAllocPickQtys(sugg.pickQtys);
                    setAllocMsg(null);
                  }}
                  className="bg-[#f1f5f9] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-3 py-1.5 text-xs font-semibold text-[#0f766e] cursor-pointer"
                >
                  Tự động gợi ý {zoneMeta.rule}
                </button>
              )}
            </div>
          </div>

          {!currentOrder ||
          currentOrder.status === 'awaiting_approval' ||
          currentOrder.status === 'shipped' ||
          currentOrder.status === 'cancelled' ? (
            <div className="py-8 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
              Hãy tạo hoặc chọn một lệnh xuất ở Bước 1 để tiến hành phân bổ pallet.
            </div>
          ) : (
            <>
              {/* Requested Items Progress */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {currentOrder.requestedItems.map((req, idx) => {
                  const selQty = pallets
                    .filter(
                      (p) =>
                        allocDraftIds.includes(p.id) &&
                        (getPalletSkuKey(p) === req.skuKey ||
                          p.name.trim().toLowerCase() === req.name.trim().toLowerCase())
                    )
                    .reduce((s, p) => s + (allocPickQtys[p.id] ?? p.qty ?? 0), 0);
                  const ok = selQty >= req.qtyRequested;
                  return (
                    <div
                      key={idx}
                      className={`p-3 border rounded-lg text-xs ${
                        ok
                          ? 'bg-[#ecfdf5] border-[#a7f3d0]'
                          : 'bg-[#fffbeb] border-[#fde68a]'
                      }`}
                    >
                      <div className="font-semibold text-[#0f172a]">{req.name}</div>
                      <div className="font-mono-tabular mt-1 text-[#475569]">
                        Đã chọn: <b>{selQty}</b> / Yêu cầu: <b>{req.qtyRequested}</b> {req.unit}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Warnings */}
              {allocationViewData.warnings.length > 0 && (
                <div className="bg-[#fffbeb] border border-[#fde68a] rounded-lg p-3 space-y-1 text-xs text-[#b45309]">
                  {allocationViewData.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Priority Table */}
              <div className="overflow-x-auto border border-[#dbe3ec]">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                      <th className="py-2.5 px-3">Chọn</th>
                      <th className="py-2.5 px-3">Thứ tự</th>
                      <th className="py-2.5 px-3">Mã pallet - Tên sản phẩm</th>
                      <th className="py-2.5 px-3">Vị trí 3D</th>
                      <th className="py-2.5 px-3">Lô (Lot)</th>
                      <th className="py-2.5 px-3">Ngày nhập</th>
                      {zoneId === 'cold' && <th className="py-2.5 px-3">HSD</th>}
                      <th className="py-2.5 px-3 text-right">SL trên kệ</th>
                      <th className="py-2.5 px-3 text-right">SL lấy</th>
                      <th className="py-2.5 px-3 text-right">Còn lại trên kệ</th>
                      <th className="py-2.5 px-3">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e2e8f0]">
                    {allocationViewData.eligibleOrdered.map((p) => {
                      const prio = allocationViewData.priorityMap.get(p.id) || 0;
                      const checked = allocDraftIds.includes(p.id);
                      const pickQty = allocPickQtys[p.id] ?? p.qty;
                      const remQty = checked ? Math.max(0, p.qty - pickQty) : p.qty;
                      const sIdx = slotAssignments.get(p.id);
                      const locStr = p.staged
                        ? 'Ở bãi xuất (chờ giao)'
                        : typeof sIdx === 'number' && layout.total > 0
                        ? (() => {
                            const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
                            return locLabel(row, col, lvl, zoneId);
                          })()
                        : 'Ngoài kệ';
                      return (
                        <tr
                          key={p.id}
                          onClick={() => handleToggleAllocPallet(p.id)}
                          className={`cursor-pointer transition-colors ${
                            checked ? 'bg-[#ecfdf5]/70' : 'hover:bg-[#f8fafc]'
                          }`}
                        >
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="accent-[#0f766e] pointer-events-none"
                            />
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                prio <= 2
                                  ? 'bg-[#e0f2fe] text-[#0369a1] border-[#bae6fd]'
                                  : 'bg-[#f1f5f9] text-[#475569] border-[#cbd5e1]'
                              }`}
                            >
                              Ưu tiên {prio}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-mono-tabular font-semibold text-[#0f172a]">
                              {p.code} - {p.name}
                            </div>
                            <div className="text-[10px] font-mono-tabular text-[#64748b]">
                              {p.lpnCode || p.code}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#0f766e] font-semibold">
                            {locStr}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#334155]">
                            {p.lotNumber || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                            {fmtDate(p.dateIn)}
                          </td>
                          {zoneId === 'cold' && (
                            <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                              {p.expiry ? fmtDate(p.expiry) : '—'}
                            </td>
                          )}
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {p.qty} {p.unit}
                          </td>
                          <td
                            className="py-2.5 px-3 text-right"
                            onClick={(e) => {
                              if (checked) e.stopPropagation();
                            }}
                          >
                            {checked ? (
                              <input
                                type="number"
                                min={1}
                                max={p.qty}
                                value={pickQty}
                                onChange={(e) =>
                                  handleUpdateAllocPickQty(p.id, e.target.value, p.qty)
                                }
                                className="w-20 bg-white border border-[#0f766e] px-2 py-0.5 text-xs font-mono-tabular text-right text-[#0f172a]"
                              />
                            ) : (
                              <span className="text-[#94a3b8] font-mono-tabular">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            <span
                              className={
                                checked && remQty > 0
                                  ? 'text-[#0284c7] font-semibold'
                                  : 'text-[#64748b]'
                              }
                            >
                              {remQty} {p.unit}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[#15803d] font-medium">
                            Khả dụng ({zoneMeta.rule})
                          </td>
                        </tr>
                      );
                    })}

                    {allocationViewData.blockedOrReserved.map(({ pallet: p, reason }) => {
                      const sIdx = slotAssignments.get(p.id);
                      const locStr = p.staged
                        ? 'Ở bãi xuất (chờ giao)'
                        : typeof sIdx === 'number' && layout.total > 0
                        ? (() => {
                            const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
                            return locLabel(row, col, lvl, zoneId);
                          })()
                        : 'Ngoài kệ';
                      return (
                        <tr key={p.id} className="bg-[#fef2f2]/60 text-[#64748b]">
                          <td className="py-2.5 px-3">
                            <Lock className="w-3.5 h-3.5 text-[#b91c1c]" />
                          </td>
                          <td className="py-2.5 px-3 text-[11px]">Bị chặn</td>
                          <td className="py-2.5 px-3 font-mono-tabular">
                            {p.code} - {p.name}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular">{locStr}</td>
                          <td className="py-2.5 px-3 font-mono-tabular">{p.lotNumber || '—'}</td>
                          <td className="py-2.5 px-3 font-mono-tabular">{fmtDate(p.dateIn)}</td>
                          {zoneId === 'cold' && (
                            <td className="py-2.5 px-3 font-mono-tabular">
                              {p.expiry ? fmtDate(p.expiry) : '—'}
                            </td>
                          )}
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {p.qty} {p.unit}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">—</td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {p.qty} {p.unit}
                          </td>
                          <td className="py-2.5 px-3 text-[#b91c1c] font-semibold">{reason}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleConfirmAllocation}
                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-5 py-2 text-xs inline-flex items-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Xác nhận phân bổ ({allocDraftIds.length} pallet)
                </button>
                {currentOrder.status === 'allocated' && (
                  <button
                    type="button"
                    onClick={() => setSubTab('picking')}
                    className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    Sang Bước 3: Lấy hàng (Picking) <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {allocMsg && (
                <div
                  className={`text-xs px-3 py-2 rounded border ${
                    allocMsg.ok
                      ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                      : 'bg-[#fffbeb] border-[#fde68a] text-[#b45309]'
                  }`}
                >
                  {allocMsg.text}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ===================== STEP 3: LẤY HÀNG (PICKING) ===================== */}
      {subTab === 'picking' && (
        <div className="space-y-4">
          {outboundReturnNotice && (
            <div className="bg-[#ecfdf5] border border-[#a7f3d0] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#065f46] font-medium">
                <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                <span>{outboundReturnNotice.text}</span>
              </div>
              {onClearOutboundReturnNotice && (
                <button
                  type="button"
                  onClick={onClearOutboundReturnNotice}
                  className="px-2.5 py-1 rounded border border-[#a7f3d0] bg-white hover:bg-[#f0fdf4] text-[11px] font-semibold text-[#065f46] cursor-pointer"
                >
                  Đóng
                </button>
              )}
            </div>
          )}

          <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0f766e]">
                  Bước 3: Lấy hàng trên kệ (Picking — ưu tiên gần cửa trước)
                </h3>
                <p className="text-xs text-[#64748b] mt-0.5">
                  Điều xe nâng 3D xuống kệ lấy từng pallet hoặc tất cả, hoặc quét PDA 2 lớp xác nhận thủ công.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={pickingOrder?.id || ''}
                  onChange={(e) => {
                    setActiveOrderId(e.target.value || null);
                    setPickFeedback(null);
                  }}
                  className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                >
                  <option value="">-- Chọn lệnh lấy hàng --</option>
                  {outboundOrders
                    .filter((o) => o.status === 'allocated' || o.status === 'picking')
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.doCode} — {o.customer} ({o.pickedPalletIds.length}/
                        {o.allocatedPalletIds.length})
                      </option>
                    ))}
                </select>
                {pickingOrder &&
                  pickingList.some((x) => !x.picked && typeof x.slotIdx === 'number') && (
                    <button
                      type="button"
                      onClick={() => {
                        const ids = pickingList
                          .filter((x) => !x.picked && typeof x.slotIdx === 'number')
                          .map((x) => x.pallet.id);
                        if (ids.length > 0) {
                          onDispatchOutboundPick(pickingOrder.id, ids);
                        }
                      }}
                      className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Truck className="w-3.5 h-3.5" />
                      Điều tất cả
                    </button>
                  )}
              </div>
            </div>

            {!pickingOrder ? (
              <div className="py-8 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
                Chưa có lệnh nào đã phân bổ để lấy hàng. Hãy xác nhận phân bổ ở Bước 2 trước.
              </div>
            ) : (
              <>
                {pickingOrder.allocatedPalletIds.length > 0 &&
                  pickingOrder.pickedPalletIds.length >= pickingOrder.allocatedPalletIds.length && (
                    <div className="bg-[#ecfdf5] border border-[#a7f3d0] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#065f46]">
                      <span className="font-medium">
                        Đã lấy đủ {pickingOrder.pickedPalletIds.length}/
                        {pickingOrder.allocatedPalletIds.length} pallet cho lệnh{' '}
                        <b>{pickingOrder.doCode}</b>!
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveOrderId(pickingOrder.id);
                          setSubTab('pack');
                        }}
                        className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        Sang Bước 4: Kiểm &amp; đóng gói <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                <div className="overflow-x-auto border border-[#dbe3ec]">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                        <th className="py-2.5 px-3">Lộ trình</th>
                        <th className="py-2.5 px-3">Mã pallet - Tên sản phẩm</th>
                        <th className="py-2.5 px-3">Vị trí 3D</th>
                        <th className="py-2.5 px-3 text-right">SL</th>
                        <th className="py-2.5 px-3">Trạng thái</th>
                        <th className="py-2.5 px-3">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e2e8f0]">
                      {pickingList.map(({ pallet, slotIdx, locStr, picked, pickQty }, idx) => (
                        <tr
                          key={pallet.id}
                          className={picked ? 'bg-[#ecfdf5]/50' : 'hover:bg-[#f8fafc]'}
                        >
                          <td className="py-2.5 px-3 font-mono-tabular font-semibold text-[#0284c7]">
                            #{idx + 1}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-mono-tabular font-semibold text-[#0f172a]">
                              {pallet.code} - {pallet.name}
                            </div>
                            <div className="text-[10px] font-mono-tabular text-[#64748b]">
                              {pallet.lpnCode || pallet.code}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular font-semibold text-[#0f766e]">
                            {locStr}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {!picked && pickQty < pallet.qty ? (
                              <span>
                                <b className="text-[#0284c7]">Lấy {pickQty}</b> / {pallet.qty}{' '}
                                {pallet.unit}
                              </span>
                            ) : (
                              <span>
                                {pallet.qty} {pallet.unit}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {picked ? (
                              <span className="text-[#15803d] font-semibold inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Đã lấy hàng
                              </span>
                            ) : (
                              <span className="text-[#b45309] font-medium">Chờ lấy</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              {typeof slotIdx === 'number' && !picked && (
                                <button
                                  type="button"
                                  onClick={() => onLocateIn3D(pallet.id)}
                                  className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#0f766e] px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <MapPin className="w-3 h-3" />
                                  Định vị 3D
                                </button>
                              )}
                              {!picked && (
                                <button
                                  type="button"
                                  disabled={typeof slotIdx !== 'number'}
                                  onClick={() =>
                                    onDispatchOutboundPick(pickingOrder.id, [pallet.id])
                                  }
                                  className="bg-[#0f766e] hover:bg-[#0d9488] disabled:opacity-40 text-white font-semibold px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Truck className="w-3 h-3" />
                                  Điều xe nâng lấy hàng
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Manual 2-Layer PDA Scan */}
                {pickingList.some((x) => !x.picked) && (
                  <form
                    onSubmit={handleManualVerifyPick}
                    className="bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0f766e] inline-flex items-center gap-1.5">
                        <ScanBarcode className="w-4 h-4" />
                        Quét xác nhận thủ công 2 lớp (LPN + Vị trí kệ)
                      </span>
                      <select
                        value={pickTargetId}
                        onChange={(e) => {
                          setPickTargetId(e.target.value);
                          setPickScanLpn('');
                          setPickScanSlot('');
                          setPickLpnFlash(false);
                          setPickSlotFlash(false);
                          setPickLpnScanned(false);
                          setPickSlotScanned(false);
                          setPickFeedback(null);
                        }}
                        className="bg-white border border-[#cbd5e1] px-2.5 py-1 text-xs font-mono-tabular text-[#0f172a]"
                      >
                        {pickingList
                          .filter((x) => !x.picked)
                          .map((x) => (
                            <option key={x.pallet.id} value={x.pallet.id}>
                              {x.pallet.code} - {x.pallet.name} ({x.locStr})
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="flex items-center gap-2 text-[11px] text-[#64748b] mb-1">
                          <span>Lớp 1: Quét mã LPN / Pallet</span>
                          <span
                            className={`text-[10px] font-semibold text-[#15803d] bg-[#dcfce7] border border-[#86efac] px-1.5 transition-opacity duration-200 ${
                              pickLpnScanned && pickScanLpn
                                ? 'opacity-100'
                                : 'opacity-0 pointer-events-none'
                            }`}
                          >
                            Đã quét
                          </span>
                        </label>
                        <div className="flex gap-1.5">
                          <input
                            ref={pickLpnInputRef}
                            type="text"
                            value={pickScanLpn}
                            onChange={(e) => {
                              setPickScanLpn(e.target.value);
                              setPickLpnScanned(false);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                pickSlotInputRef.current?.focus();
                              }
                            }}
                            placeholder={
                              selectedPickItem
                                ? selectedPickItem.pallet.lpnCode || selectedPickItem.pallet.code
                                : 'Chọn pallet ở trên'
                            }
                            className={`flex-1 min-w-0 border px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a] transition-colors duration-200 ${
                              pickLpnFlash
                                ? 'bg-[#dcfce7] border-[#16a34a]'
                                : 'bg-white border-[#cbd5e1]'
                            }`}
                          />
                          <button
                            type="button"
                            disabled={!selectedPickItem}
                            onClick={triggerSampleScanLpn}
                            className="bg-[#f1f5f9] hover:bg-[#e2e8f0] disabled:opacity-50 disabled:cursor-not-allowed border border-[#cbd5e1] px-2.5 text-[11px] text-[#334155] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Quét mẫu
                          </button>
                        </div>
                      </div>
                      <div>
                        <label className="flex items-center gap-2 text-[11px] text-[#64748b] mb-1">
                          <span>Lớp 2: Quét mã vị trí kệ</span>
                          <span
                            className={`text-[10px] font-semibold text-[#15803d] bg-[#dcfce7] border border-[#86efac] px-1.5 transition-opacity duration-200 ${
                              pickSlotScanned && pickScanSlot
                                ? 'opacity-100'
                                : 'opacity-0 pointer-events-none'
                            }`}
                          >
                            Đã quét
                          </span>
                        </label>
                        <div className="flex gap-1.5">
                          <input
                            ref={pickSlotInputRef}
                            type="text"
                            value={pickScanSlot}
                            onChange={(e) => {
                              setPickScanSlot(e.target.value);
                              setPickSlotScanned(false);
                            }}
                            placeholder={
                              selectedPickItem
                                ? selectedPickItem.locStr
                                : 'Chọn pallet ở trên'
                            }
                            className={`flex-1 min-w-0 border px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a] transition-colors duration-200 ${
                              pickSlotFlash
                                ? 'bg-[#dcfce7] border-[#16a34a]'
                                : 'bg-white border-[#cbd5e1]'
                            }`}
                          />
                          <button
                            type="button"
                            disabled={!selectedPickItem}
                            onClick={triggerSampleScanSlot}
                            className="bg-[#f1f5f9] hover:bg-[#e2e8f0] disabled:opacity-50 disabled:cursor-not-allowed border border-[#cbd5e1] px-2.5 text-[11px] text-[#334155] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Quét mẫu
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-4 py-1.5 text-xs cursor-pointer"
                      >
                        Xác nhận lấy hàng
                      </button>
                      <button
                        type="button"
                        disabled={!selectedPickItem}
                        onClick={triggerSampleScanBoth}
                        className="bg-white hover:bg-[#ecfdf5] disabled:opacity-50 disabled:cursor-not-allowed border border-[#0f766e] text-[#0f766e] font-semibold px-3 py-1.5 text-xs cursor-pointer"
                      >
                        Quét mẫu cả 2 lớp
                      </button>
                    </div>

                    {pickFeedback && (
                      <div
                        className={`text-xs px-3 py-2 rounded border ${
                          pickFeedback.ok
                            ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                            : 'bg-[#fef2f2] border-[#fecaca] text-[#b91c1c]'
                        }`}
                      >
                        {pickFeedback.text}
                      </div>
                    )}
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* ===================== STEP 4: KIỂM & ĐÓNG GÓI ===================== */}
      {subTab === 'pack' && (
        <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0f766e]">
                Bước 4: Kiểm đếm thực xuất, bao bì &amp; Đóng gói
              </h3>
              <p className="text-xs text-[#64748b] mt-0.5">
                Quét đối chiếu LPN với phân bổ, xác nhận SL/cân nặng thực xuất và kiểm tra bao bì.
              </p>
            </div>
            <select
              value={packOrder?.id || ''}
              onChange={(e) => {
                setActiveOrderId(e.target.value || null);
                setPackFeedback(null);
              }}
              className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
            >
              <option value="">-- Chọn lệnh cần kiểm &amp; đóng gói --</option>
              {outboundOrders
                .filter(
                  (o) =>
                    o.pickedPalletIds.length > 0 &&
                    o.status !== 'awaiting_approval' &&
                    o.status !== 'shipped' &&
                    o.status !== 'cancelled'
                )
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.doCode} — {o.customer} ({o.pickedPalletIds.length} pallet)
                  </option>
                ))}
            </select>
          </div>

          {!packOrder ? (
            <div className="py-8 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
              Chưa có pallet nào đã lấy hàng. Hãy hoàn thành Bước 3 trước.
            </div>
          ) : (
            <div className="space-y-4">
              {packOrder.pickedPalletIds.map((pid) => {
                const pal = pallets.find((p) => p.id === pid);
                if (!pal) return null;
                const edit = packEdits[pid] || {
                  palletId: pid,
                  lpnVerified: false,
                  actualQty: pal.qty,
                  actualWeight: pal.qty * (pal.unitWeight || 0),
                  condition: 'ok' as const,
                  note: '',
                  photos: [],
                };
                const replacements =
                  edit.condition === 'damaged' ? getReplacementCandidates(pal) : [];

                return (
                  <div
                    key={pid}
                    className={`border rounded-xl p-4 space-y-3 ${
                      edit.condition === 'damaged'
                        ? 'border-[#fecaca] bg-[#fef2f2]/50'
                        : 'border-[#dbe3ec] bg-[#f8fafc]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-[#0f172a] font-mono-tabular">
                          {pal.code} - {pal.name}
                        </div>
                        <div className="text-[11px] text-[#64748b] font-mono-tabular">
                          LPN: {pal.lpnCode || pal.code} · Lô: {pal.lotNumber || '—'} · SL trên sổ:{' '}
                          {pal.qty} {pal.unit}
                        </div>
                      </div>
                      {edit.lpnVerified ? (
                        <span className="text-[11px] font-semibold text-[#15803d] inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Đã khớp LPN
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={packScanInputs[pid] || ''}
                            onChange={(e) =>
                              setPackScanInputs((prev) => ({ ...prev, [pid]: e.target.value }))
                            }
                            placeholder={pal.lpnCode || pal.code}
                            className="bg-white border border-[#cbd5e1] px-2 py-1 text-xs font-mono-tabular w-36"
                          />
                          <button
                            type="button"
                            onClick={() => handlePackLpnVerify(pal)}
                            className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            Đối chiếu LPN
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPackEdits((prev) => ({
                                ...prev,
                                [pid]: { ...edit, lpnVerified: true },
                              }))
                            }
                            className="bg-white hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#0f766e] font-medium px-2 py-1 text-[11px] cursor-pointer"
                          >
                            Quét nhanh
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] text-[#64748b] mb-1">
                          SL thực xuất ({pal.unit})
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={edit.actualQty}
                          onChange={(e) =>
                            setPackEdits((prev) => ({
                              ...prev,
                              [pid]: {
                                ...edit,
                                actualQty: Math.max(0, parseFloat(e.target.value) || 0),
                              },
                            }))
                          }
                          className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#64748b] mb-1">
                          Cân nặng thực tế (kg)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={edit.actualWeight}
                          onChange={(e) =>
                            setPackEdits((prev) => ({
                              ...prev,
                              [pid]: {
                                ...edit,
                                actualWeight: Math.max(0, parseFloat(e.target.value) || 0),
                              },
                            }))
                          }
                          className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#64748b] mb-1">
                          Tình trạng bao bì
                        </label>
                        <select
                          value={edit.condition}
                          onChange={(e) =>
                            setPackEdits((prev) => ({
                              ...prev,
                              [pid]: {
                                ...edit,
                                condition: e.target.value as 'ok' | 'damaged',
                              },
                            }))
                          }
                          className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs"
                        >
                          <option value="ok">OK — Nguyên vẹn</option>
                          <option value="damaged">Hư hỏng / Rách bao bì</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#64748b] mb-1">
                          Ghi chú kiểm đếm
                        </label>
                        <input
                          type="text"
                          value={edit.note || ''}
                          onChange={(e) =>
                            setPackEdits((prev) => ({
                              ...prev,
                              [pid]: { ...edit, note: e.target.value },
                            }))
                          }
                          placeholder="Ghi chú..."
                          className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>

                    {/* Anomaly Photo Upload */}
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 bg-white hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 py-1 text-[11px] text-[#334155] cursor-pointer">
                        <Plus className="w-3 h-3 text-[#0f766e]" />
                        <span>Chụp / tải ảnh kiểm tra</span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={(e) => handlePackAnomalyPhoto(e, pid)}
                          className="hidden"
                        />
                      </label>
                      {(edit.photos || []).map((ph, i) => (
                        <div key={i} className="relative inline-block">
                          <img
                            src={ph.dataUrl}
                            alt={ph.name}
                            referrerPolicy="no-referrer"
                            onClick={() => onOpenImage(ph.dataUrl)}
                            className="w-10 h-10 object-cover border border-[#cbd5e1] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setPackEdits((prev) => ({
                                ...prev,
                                [pid]: {
                                  ...edit,
                                  photos: (edit.photos || []).filter((_, idx) => idx !== i),
                                },
                              }))
                            }
                            className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-[#dc2626] text-white text-[9px] flex items-center justify-center cursor-pointer"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* Damaged pallet replacement picker */}
                    {edit.condition === 'damaged' && (
                      <div className="bg-[#fffbeb] border border-[#fde68a] rounded-lg p-3 space-y-2 text-xs">
                        <div className="flex items-center gap-1.5 text-[#b91c1c] font-semibold">
                          <ShieldAlert className="w-4 h-4 shrink-0" />
                          <span>
                            Pallet {pal.code} bị hư hỏng — chọn pallet thay thế theo {zoneMeta.rule}:
                          </span>
                        </div>
                        {replacements.length === 0 ? (
                          <div className="text-[#64748b]">
                            Không còn pallet thay thế khả dụng cùng sản phẩm trong khu này.
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {replacements.slice(0, 4).map((rep) => (
                              <button
                                key={rep.id}
                                type="button"
                                onClick={() => handleReplaceDamagedPallet(pal.id, rep.id)}
                                className="bg-white hover:bg-[#ecfdf5] border border-[#0f766e] text-[#0f766e] px-2.5 py-1 text-[11px] font-mono-tabular cursor-pointer"
                              >
                                Đổi sang {rep.code} - {rep.name} ({rep.qty} {rep.unit}
                                {rep.expiry ? ` · HSD ${fmtDate(rep.expiry)}` : ''})
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleConfirmPacking}
                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-5 py-2 text-xs inline-flex items-center gap-2 cursor-pointer"
                >
                  <Box className="w-4 h-4" />
                  Xác nhận đóng gói ({packOrder.pickedPalletIds.length} pallet)
                </button>
                {packOrder.status === 'packed' && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveOrderId(packOrder.id);
                      setSubTab('ship');
                    }}
                    className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    Sang Bước 5: Giao xe &amp; ký nhận <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {packFeedback && (
                <div
                  className={`text-xs px-3 py-2 rounded border ${
                    packFeedback.ok
                      ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                      : 'bg-[#fef2f2] border-[#fecaca] text-[#b91c1c]'
                  }`}
                >
                  {packFeedback.text}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ===================== STEP 5: GIAO XE & KÝ NHẬN ===================== */}
      {subTab === 'ship' && (
        <form
          onSubmit={handleCompleteShipping}
          className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0f766e]">
                Bước 5: Giao xe, bàn giao chứng từ &amp; Ký nhận điện tử
              </h3>
              <p className="text-xs text-[#64748b] mt-0.5">
                Hoàn tất bàn giao xe &amp; ký nhận để gửi kế toán duyệt xuất kho. Tồn kho chỉ trừ sau khi kế toán duyệt.
              </p>
            </div>
            <select
              value={shipOrder?.id || ''}
              onChange={(e) => {
                setActiveOrderId(e.target.value || null);
                setShipFeedback(null);
              }}
              className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
            >
              <option value="">-- Chọn lệnh đã đóng gói --</option>
              {outboundOrders
                .filter((o) => o.status === 'packed')
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.doCode} — {o.customer} ({o.packedPalletIds.length} pallet)
                  </option>
                ))}
            </select>
          </div>

          {!shipOrder ? (
            <div className="py-8 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
              Chưa có lệnh nào đã đóng gói. Hãy xác nhận đóng gói ở Bước 4 trước.
            </div>
          ) : (
            <>
              {shipOrder.rejectReason && (
                <div className="bg-[#fef2f2] border border-[#fecaca] rounded-lg px-4 py-3 flex items-start gap-2 text-xs text-[#b91c1c]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <b>Kế toán từ chối:</b> {shipOrder.rejectReason}
                  </div>
                </div>
              )}

              {/* Summary Strip */}
              <div className="bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-3.5 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Lệnh: <b className="font-mono-tabular text-[#0f766e]">{shipOrder.doCode}</b> ·
                    Khách hàng: <b>{shipOrder.customer}</b>
                  </span>
                  <span className="font-mono-tabular text-[#64748b]">
                    Chiến lược: <b>{shipOrder.strategy}</b> · Số pallet:{' '}
                    <b>{shipOrder.packedPalletIds.length}</b>
                  </span>
                </div>
                <div className="text-[11px] font-mono-tabular text-[#475569]">
                  Pallet bàn giao:{' '}
                  {shipOrder.packedPalletIds
                    .map((id) => {
                      const p = pallets.find((x) => x.id === id);
                      return p ? `${p.code} - ${p.name}` : id;
                    })
                    .join(', ')}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3.5">
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">
                    Loại Container / Phương tiện
                  </label>
                  <select
                    value={shipContType}
                    onChange={(e) => setShipContType(e.target.value)}
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs text-[#0f172a]"
                  >
                    {CONTAINER_TYPES.map((ct) => (
                      <option key={ct.value} value={ct.value}>
                        {ct.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">Biển số xe</label>
                  <input
                    type="text"
                    value={shipTruck}
                    onChange={(e) => setShipTruck(e.target.value)}
                    placeholder="VD: 51C-123.45"
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">Số Container</label>
                  <input
                    type="text"
                    value={shipContainer}
                    onChange={(e) => setShipContainer(e.target.value)}
                    placeholder="VD: TEMU1234567"
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">Số Seal niêm phong</label>
                  <input
                    type="text"
                    value={shipSeal}
                    onChange={(e) => setShipSeal(e.target.value)}
                    placeholder="VD: SL-9081234"
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">
                    Tên tài xế / Người nhận
                  </label>
                  <input
                    type="text"
                    value={shipDriver}
                    onChange={(e) => setShipDriver(e.target.value)}
                    placeholder="Họ và tên"
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">Số CCCD</label>
                  <input
                    type="text"
                    value={shipCccd}
                    onChange={(e) => setShipCccd(e.target.value)}
                    placeholder="12 số"
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-[#64748b] mb-1">Ghi chú giao nhận</label>
                  <input
                    type="text"
                    value={shipNote}
                    onChange={(e) => setShipNote(e.target.value)}
                    placeholder="Ghi chú bàn giao..."
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs text-[#0f172a]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
                <SignaturePad ref={sigPadRef} />

                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1.5">
                    Ảnh chụp niêm phong &amp; bàn giao lên xe
                  </label>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-3 py-2 text-xs text-[#334155] cursor-pointer">
                      <Plus className="w-3.5 h-3.5 text-[#0f766e]" />
                      <span>Tải ảnh bàn giao</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={handleShipPhotoUpload}
                        className="hidden"
                      />
                    </label>
                    {shipPhotos.map((ph, idx) => (
                      <div key={idx} className="relative inline-block">
                        <img
                          src={ph.dataUrl}
                          alt={ph.name}
                          referrerPolicy="no-referrer"
                          onClick={() => onOpenImage(ph.dataUrl)}
                          className="w-14 h-14 object-cover border border-[#cbd5e1] cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShipPhotos((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#dc2626] text-white text-[10px] flex items-center justify-center cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <button
                type="submit"
                className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-5 py-2 text-xs inline-flex items-center gap-2 cursor-pointer"
              >
                <FileCheck2 className="w-4 h-4" />
                Hoàn tất bàn giao &amp; Gửi kế toán duyệt
              </button>
            </>
          )}

          {shipFeedback && (
            <div
              className={`text-xs px-3 py-2 rounded border ${
                shipFeedback.ok
                  ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                  : 'bg-[#fef2f2] border-[#fecaca] text-[#b91c1c]'
              }`}
            >
              <div>{shipFeedback.text}</div>
              {shipFeedback.ok && (
                <button
                  type="button"
                  onClick={() => setSubTab('history')}
                  className="mt-1.5 inline-flex items-center gap-1 text-[#0f766e] font-semibold hover:underline cursor-pointer"
                >
                  Sang Bước 6: Duyệt &amp; Lịch sử xuất <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </form>
      )}

      {/* ===================== STEP 6: DUYỆT & LỊCH SỬ XUẤT ===================== */}
      {subTab === 'history' && (() => {
        const awaitingOrders = outboundOrders
          .filter((o) => o.status === 'awaiting_approval')
          .slice()
          .sort((a, b) => (b.handedOverAt || b.createdAt || '').localeCompare(a.handedOverAt || a.createdAt || ''));

        return (
          <div className="space-y-5">
            {/* Pending Accounting Approval Panel */}
            <div className="bg-white border border-[#fcd34d] rounded-xl shadow-xs p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#b45309] inline-flex items-center gap-1.5">
                  <FileCheck2 className="w-4 h-4" />
                  Lệnh chờ kế toán duyệt ({awaitingOrders.length})
                </h3>
                <span className="text-[11px] text-[#64748b]">
                  Hàng đã bàn giao lên xe. Tồn kho chỉ trừ và tạo phiếu xuất sau khi kế toán duyệt.
                </span>
              </div>

              {awaitingOrders.length === 0 ? (
                <div className="py-5 text-center text-xs text-[#64748b] border border-dashed border-[#fde68a] bg-[#fffbeb]/40 rounded-lg">
                  Hiện không có lệnh xuất nào đang chờ kế toán duyệt.
                </div>
              ) : (
                <div className="overflow-x-auto border border-[#fde68a]">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#fffbeb] text-[#92400e] border-b border-[#fde68a] text-left">
                        <th className="py-2 px-3">Mã DO</th>
                        <th className="py-2 px-3">Khách hàng</th>
                        <th className="py-2 px-3">Sản phẩm thực xuất</th>
                        <th className="py-2 px-3 text-right">Số pallet</th>
                        <th className="py-2 px-3 text-right">Tổng KL (kg)</th>
                        <th className="py-2 px-3">Xe / Tài xế</th>
                        <th className="py-2 px-3">Bàn giao lúc</th>
                        <th className="py-2 px-3">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#fef3c7]">
                      {awaitingOrders.map((ord) => {
                        const wgt = getOrderTotalWeight(ord);
                        return (
                          <tr key={ord.id} className="hover:bg-[#fffbeb]/50">
                            <td className="py-2.5 px-3 font-mono-tabular font-semibold text-[#0f766e]">
                              {ord.doCode}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-[#0f172a]">
                              {ord.customer}
                            </td>
                            <td className="py-2.5 px-3 text-[#334155]">
                              {formatOrderProductText(ord)}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-right">
                              {ord.allocatedPalletIds.length}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-right">
                              {wgt !== null ? `${wgt.toLocaleString('vi-VN')} kg` : '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                              {[ord.truck || ord.container, ord.driver].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                              {ord.handedOverAt || ord.createdAt}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setPreviewOrderId(ord.id)}
                                  className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#334155] px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                  Xem phiếu xuất
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setApprovalOrderId(ord.id);
                                    setApproverName('');
                                    setApprovalNoteInput('');
                                    setApprovalModalErr(null);
                                  }}
                                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <FileCheck2 className="w-3 h-3" />
                                  Kế toán duyệt
                                </button>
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

            {/* Full Outbound History */}
            <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#0f766e] inline-flex items-center gap-1.5">
                    <History className="w-4 h-4" />
                    Bước 6: Lịch sử lệnh xuất &amp; Phiếu bàn giao ({zoneMeta.label})
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 flex-1 max-w-xl justify-end">
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Tìm mã DO, khách hàng, mã pallet..."
                    className="flex-1 min-w-[200px] bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                  />
                  <select
                    value={historyStatusFilter}
                    onChange={(e) =>
                      setHistoryStatusFilter(e.target.value as 'all' | OutboundOrder['status'])
                    }
                    className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs text-[#0f172a]"
                  >
                    <option value="all">Tất cả trạng thái</option>
                    <option value="awaiting_approval">Chờ giao hàng</option>
                    <option value="shipped">Đã giao hàng</option>
                    <option value="packed">Đã đóng gói</option>
                    <option value="picking">Đã lấy hàng</option>
                    <option value="allocated">Đã phân bổ</option>
                    <option value="draft">Nháp</option>
                    <option value="cancelled">Đã hủy</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto border border-[#dbe3ec]">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                      <th className="py-2.5 px-3">Mã DO</th>
                      <th className="py-2.5 px-3">Khách hàng</th>
                      <th className="py-2.5 px-3">Sản phẩm</th>
                      <th className="py-2.5 px-3">Phân loại</th>
                      <th className="py-2.5 px-3 text-right">Số pallet</th>
                      <th className="py-2.5 px-3 text-right">Tổng KL (kg)</th>
                      <th className="py-2.5 px-3">Phương tiện / Xe</th>
                      <th className="py-2.5 px-3">Thời gian</th>
                      <th className="py-2.5 px-3">Trạng thái</th>
                      <th className="py-2.5 px-3">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e2e8f0]">
                    {filteredHistory.map((ord) => {
                      const badge = STATUS_BADGE[ord.status];
                      const totalWgt = getOrderTotalWeight(ord);
                      const catCodes = getOrderCategoryCodes(ord);
                      const canCancel =
                        ord.pickedPalletIds.length === 0 &&
                        ord.status !== 'awaiting_approval' &&
                        ord.status !== 'shipped' &&
                        ord.status !== 'cancelled';
                      return (
                        <tr key={ord.id} className="hover:bg-[#f8fafc]">
                          <td className="py-2.5 px-3 font-mono-tabular font-semibold text-[#0f766e]">
                            {ord.doCode}
                          </td>
                          <td className="py-2.5 px-3 text-[#0f172a] font-medium">{ord.customer}</td>
                          <td className="py-2.5 px-3 text-[#334155]">
                            {formatOrderProductText(ord)}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#475569] whitespace-nowrap">
                            {catCodes}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {ord.allocatedPalletIds.length}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-right">
                            {totalWgt !== null ? `${totalWgt.toLocaleString('vi-VN')} kg` : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                            {ord.truck || ord.container || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#475569]">
                            {ord.createdAt}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap inline-block ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            {ord.status === 'shipped' && ord.approvedBy && (
                              <div className="text-[10px] text-[#15803d] mt-0.5 font-mono-tabular whitespace-nowrap">
                                Duyệt bởi {ord.approvedBy}
                                {ord.approvedAt ? ` lúc ${ord.approvedAt}` : ''}
                              </div>
                            )}
                            {ord.status === 'cancelled' && ord.rejectReason && (
                              <div className="text-[10px] text-[#b91c1c] mt-0.5 whitespace-nowrap">
                                Lý do: {ord.rejectReason}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setPreviewOrderId(ord.id)}
                                className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#334155] px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                Xem phiếu xuất
                              </button>
                              {ord.status === 'awaiting_approval' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setApprovalOrderId(ord.id);
                                    setApproverName('');
                                    setApprovalNoteInput('');
                                    setApprovalModalErr(null);
                                  }}
                                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <FileCheck2 className="w-3 h-3" />
                                  Kế toán duyệt
                                </button>
                              )}
                              {canCancel && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateOutboundOrder({ ...ord, status: 'cancelled' })
                                  }
                                  className="bg-[#dc2626]/10 hover:bg-[#dc2626] border border-[#dc2626]/40 text-[#b91c1c] hover:text-white px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Ban className="w-3 h-3" />
                                  Hủy lệnh
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredHistory.length === 0 && (
                  <div className="p-8 text-center text-xs text-[#64748b]">
                    Không tìm thấy lệnh xuất phù hợp.
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Outbound Slip Preview Modal */}
      {previewOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setPreviewOrderId(null)}
        >
          <div
            className="bg-white border border-[#dbe3ec] rounded-xl shadow-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#e2e8f0] pb-3 gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-base font-semibold text-[#0f172a] font-mono-tabular">
                    Phiếu xuất kho — {previewOrder.doCode}
                  </h4>
                  {previewOrder.status === 'awaiting_approval' && (
                    <span className="text-[10px] font-bold tracking-wide px-2 py-0.5 rounded border bg-[#fef3c7] text-[#b45309] border-[#fcd34d]">
                      CHỜ KẾ TOÁN DUYỆT
                    </span>
                  )}
                  {previewOrder.status === 'shipped' && (
                    <span className="text-[10px] font-bold tracking-wide px-2 py-0.5 rounded border bg-[#dcfce7] text-[#15803d] border-[#86efac]">
                      ĐÃ DUYỆT ({previewOrder.approvedBy || 'Kế toán'}
                      {previewOrder.approvedAt ? ` · ${previewOrder.approvedAt}` : ''})
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#64748b] mt-0.5">
                  {zoneMeta.label} ({previewOrder.strategy}) · Tạo lúc {previewOrder.createdAt}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOrderId(null)}
                className="p-1.5 text-[#64748b] hover:text-[#0f172a] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-3">
              <div>
                Khách hàng: <b className="text-[#0f172a]">{previewOrder.customer}</b>
              </div>
              <div>
                Dock: <b className="text-[#0f172a]">{previewOrder.dock}</b>
              </div>
              <div>
                Phương tiện: <b className="text-[#0f172a]">{previewOrder.contType || previewIoRecord?.contType || '—'}</b>
              </div>
              <div>
                Xe / Cont / Seal:{' '}
                <b className="font-mono-tabular text-[#0f172a]">
                  {[previewOrder.truck || previewIoRecord?.truck, previewOrder.container || previewIoRecord?.cont, previewOrder.seal || previewIoRecord?.seal]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </b>
              </div>
              <div>
                Tài xế / Người nhận:{' '}
                <b className="text-[#0f172a]">
                  {previewOrder.driver || previewIoRecord?.person || '—'}
                </b>
              </div>
              <div>
                CCCD:{' '}
                <b className="font-mono-tabular text-[#0f172a]">
                  {previewOrder.cccd || previewIoRecord?.cccd || '—'}
                </b>
              </div>
              <div>
                Số pallet:{' '}
                <b className="font-mono-tabular text-[#0f172a]">
                  {previewOrder.allocatedPalletIds.length}
                </b>
              </div>
              <div>
                Tổng KL:{' '}
                <b className="font-mono-tabular text-[#0f172a]">
                  {(() => {
                    const w = getOrderTotalWeight(previewOrder);
                    return w !== null ? `${w.toLocaleString('vi-VN')} kg` : '—';
                  })()}
                </b>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#0f766e]">
                {previewOrder.status === 'shipped' || previewOrder.status === 'awaiting_approval'
                  ? 'Sản phẩm thực giao'
                  : 'Sản phẩm đặt xuất'}
              </div>
              <div className="border border-[#dbe3ec] divide-y divide-[#e2e8f0] text-xs">
                {getOrderProductLines(previewOrder).map((it, idx) => (
                  <div key={idx} className="px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-medium text-[#0f172a]">{it.name}</span>
                    <span className="font-mono-tabular text-[#334155]">
                      <b>{it.qty.toLocaleString('vi-VN')}</b> {it.unit}
                      {!it.isActual ? (
                        <span className="text-[#64748b]"> (đặt)</span>
                      ) : it.qtyRequested !== undefined && it.qty !== it.qtyRequested ? (
                        <span className="text-[#64748b]">
                          {' '}
                          (đặt {it.qtyRequested.toLocaleString('vi-VN')})
                        </span>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#0f766e]">
                Chi tiết pallet xuất ({previewOrder.allocatedPalletIds.length})
              </div>
              <div className="border border-[#dbe3ec] divide-y divide-[#e2e8f0] text-xs">
                {previewOrder.allocatedPalletIds.map((pid) => {
                  const p = pallets.find((x) => x.id === pid);
                  const pd = previewOrder.packDetails?.[pid];
                  const palQty = pd ? pd.actualQty : p?.qty ?? 0;
                  const palWgt =
                    pd && Number.isFinite(pd.actualWeight)
                      ? pd.actualWeight
                      : (p?.qty ?? 0) * (p?.unitWeight ?? 0);
                  return (
                    <div key={pid} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-mono-tabular">
                        <b>{p ? `${p.code} - ${p.name}` : pid}</b>{' '}
                        {p?.lotNumber ? `[${p.lotNumber}]` : ''}
                      </span>
                      <span className="font-mono-tabular text-[#475569]">
                        {palQty.toLocaleString('vi-VN')} {p?.unit || ''} ·{' '}
                        {palWgt.toLocaleString('vi-VN')} kg
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {(previewOrder.photos?.length || previewIoRecord?.photos?.length) ? (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[#0f766e]">Ảnh đính kèm</div>
                <div className="flex flex-wrap gap-2">
                  {(previewOrder.photos || previewIoRecord?.photos || []).map((ph, idx) => (
                    <img
                      key={idx}
                      src={ph.dataUrl}
                      alt={ph.name}
                      referrerPolicy="no-referrer"
                      onClick={() => onOpenImage(ph.dataUrl)}
                      className="w-16 h-16 object-cover border border-[#cbd5e1] cursor-pointer"
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {(previewOrder.signature || previewIoRecord?.signature) && (
              <div className="space-y-1">
                <div className="text-xs font-semibold text-[#0f766e]">Chữ ký điện tử xác nhận</div>
                <img
                  src={(previewOrder.signature || previewIoRecord?.signature)!}
                  alt="Chữ ký xuất kho"
                  referrerPolicy="no-referrer"
                  onClick={() => onOpenImage((previewOrder.signature || previewIoRecord?.signature)!)}
                  className="h-20 border border-[#cbd5e1] bg-white cursor-pointer"
                />
              </div>
            )}

            {previewOrder.note && (
              <div className="text-xs text-[#475569]">Ghi chú: {previewOrder.note}</div>
            )}
          </div>
        </div>
      )}

      {/* Accounting Approval Modal */}
      {(() => {
        const approvalOrder = approvalOrderId
          ? outboundOrders.find((o) => o.id === approvalOrderId) || null
          : null;
        if (!approvalOrder) return null;
        const wgt = getOrderTotalWeight(approvalOrder);
        return (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setApprovalOrderId(null)}
          >
            <div
              className="bg-white border border-[#dbe3ec] rounded-xl shadow-lg max-w-lg w-full p-5 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-[#e2e8f0] pb-3">
                <div>
                  <h4 className="text-base font-semibold text-[#0f172a] font-mono-tabular">
                    Kế toán duyệt xuất kho — {approvalOrder.doCode}
                  </h4>
                  <div className="text-xs text-[#64748b]">
                    {zoneMeta.label} ({approvalOrder.strategy}) · Bàn giao lúc{' '}
                    {approvalOrder.handedOverAt || approvalOrder.createdAt}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setApprovalOrderId(null)}
                  className="p-1.5 text-[#64748b] hover:text-[#0f172a] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-3 text-xs space-y-1.5">
                <div>
                  Khách hàng: <b className="text-[#0f172a]">{approvalOrder.customer}</b>
                </div>
                <div>
                  Sản phẩm thực giao:{' '}
                  <b className="text-[#0f766e]">{formatOrderProductText(approvalOrder)}</b>
                </div>
                <div className="font-mono-tabular text-[#475569]">
                  Số pallet: <b>{approvalOrder.allocatedPalletIds.length}</b> · Tổng KL:{' '}
                  <b>{wgt !== null ? `${wgt.toLocaleString('vi-VN')} kg` : '—'}</b>
                </div>
                <div className="font-mono-tabular text-[#475569]">
                  Xe / Tài xế:{' '}
                  <b>
                    {[approvalOrder.truck || approvalOrder.container, approvalOrder.driver]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </b>
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                    Tên kế toán duyệt <span className="text-[#dc2626]">*</span>
                  </label>
                  <input
                    type="text"
                    value={approverName}
                    onChange={(e) => {
                      setApproverName(e.target.value);
                      setApprovalModalErr(null);
                    }}
                    placeholder="Nhập họ tên kế toán duyệt..."
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-3 py-2 text-xs text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                    Ghi chú duyệt / Lý do từ chối
                  </label>
                  <textarea
                    rows={2}
                    value={approvalNoteInput}
                    onChange={(e) => {
                      setApprovalNoteInput(e.target.value);
                      setApprovalModalErr(null);
                    }}
                    placeholder="Ghi chú chứng từ (hoặc nhập lý do nếu từ chối trả lại)..."
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-3 py-2 text-xs text-[#0f172a]"
                  />
                </div>
              </div>

              {approvalModalErr && (
                <div className="text-xs px-3 py-2 rounded border bg-[#fef2f2] border-[#fecaca] text-[#b91c1c]">
                  {approvalModalErr}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#e2e8f0]">
                <button
                  type="button"
                  onClick={() => {
                    if (!approvalNoteInput.trim()) {
                      setApprovalModalErr('Vui lòng nhập lý do từ chối để trả lại lệnh về Bước 5.');
                      return;
                    }
                    onRejectOutboundOrder(approvalOrder.id, approvalNoteInput.trim());
                    setApprovalOrderId(null);
                    setApproverName('');
                    setApprovalNoteInput('');
                    setApprovalModalErr(null);
                  }}
                  className="bg-[#dc2626]/10 hover:bg-[#dc2626] border border-[#dc2626]/40 text-[#b91c1c] hover:text-white font-semibold px-3.5 py-2 text-xs cursor-pointer"
                >
                  Từ chối / Trả lại
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!approverName.trim()) {
                      setApprovalModalErr('Vui lòng nhập tên kế toán duyệt trước khi xác nhận.');
                      return;
                    }
                    onApproveOutboundOrder(
                      approvalOrder.id,
                      approverName.trim(),
                      approvalNoteInput.trim() || undefined
                    );
                    setApprovalOrderId(null);
                    setApproverName('');
                    setApprovalNoteInput('');
                    setApprovalModalErr(null);
                  }}
                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  Duyệt giao hàng
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
