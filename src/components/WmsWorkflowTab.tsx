import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AsnRecord,
  CycleCountTask,
  IoRecord,
  PalletMoveCommand,
  PalletRecord,
  StorageType,
  UploadedFileItem,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  WAREHOUSE_ZONES,
  computeAbcClassification,
  deriveProductGroup,
  fileToDataURLCompressed,
  fmtDate,
  fmtVND,
  generateStandardLotCode,
  locLabel,
  nextLotSequenceForDay,
  nowLocalISO,
  palletStatus,
  rclToSlotIndex,
  slotIndexToRCL,
  suggestEmptyPutAwaySlotForPallet,
  todayISO,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Lock,
  PackageCheck,
  Plus,
  QrCode,
  ScanBarcode,
  Search,
  Truck,
} from 'lucide-react';

import {
  buildGs1128Payload,
  defaultCategoryForZone,
  generateSkuCode,
  getCategoriesForZone,
  getCategoryLabel,
} from '../utils/gs1Barcode';
import { Gs1BarcodeSvg } from './Gs1BarcodeSvg';

const ZONE_CATEGORY_HINT: Record<WarehouseZoneId, string> = {
  normal: 'FIFO · hàng tiêu dùng, thời trang, điện tử',
  material: 'LIFO · nguyên vật liệu, bao bì',
  cold: 'FEFO · thực phẩm, dược phẩm (có hạn sử dụng)',
};

export type WmsSubTab = 'asn' | 'qc_lpn' | 'putaway' | 'cycle' | 'trace_sop';

export interface RecentPalletBatch {
  ids: string[];
  skuCode: string;
  createdAt: number;
}

interface PalletProductOption {
  key: string;
  representative: PalletRecord;
  palletCodes: string[];
  palletCount: number;
  totalQty: number;
  maxCreatedAtMs: number;
  isRecent: boolean;
  isPending: boolean;
  linkedPalletIds: string[];
}

interface WmsWorkflowTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  asns: AsnRecord[];
  cycleCounts: CycleCountTask[];
  ioRecords: IoRecord[];
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  subTab?: WmsSubTab;
  onSubTabChange?: (next: WmsSubTab) => void;
  putAwayReturnNotice?: { id: string; text: string } | null;
  onClearPutAwayReturnNotice?: () => void;
  recentPalletBatch?: RecentPalletBatch | null;
  onClearRecentPalletBatch?: () => void;
  onAddAsn: (asn: AsnRecord) => void;
  onUpdateAsn: (asn: AsnRecord) => void;
  onFinalizeAsnToPallets: (
    asn: AsnRecord,
    createdPallets: PalletRecord[],
    updatedPallets?: PalletRecord[]
  ) => void;
  onConfirmPutAway3D: (
    palletId: string,
    targetSlot: number,
    actor: string,
    lockSlot?: boolean
  ) => void;
  onAddCycleCount: (task: CycleCountTask) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onOpenImage: (src: string) => void;
  onLocateIn3D: (palletId: string) => void;
  onEnqueueMove: (cmd: Omit<PalletMoveCommand, 'id'>) => void;
}

export const WmsWorkflowTab: React.FC<WmsWorkflowTabProps> = ({
  zoneId,
  pallets,
  asns,
  cycleCounts,
  ioRecords,
  layout,
  slotAssignments,
  subTab: controlledSubTab,
  onSubTabChange,
  putAwayReturnNotice,
  onClearPutAwayReturnNotice,
  recentPalletBatch,
  onClearRecentPalletBatch,
  onAddAsn,
  onUpdateAsn,
  onFinalizeAsnToPallets,
  onConfirmPutAway3D,
  onAddCycleCount,
  onUpdateCycleCount,
  onOpenImage,
  onLocateIn3D,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [internalSubTab, setInternalSubTab] = useState<WmsSubTab>('asn');
  const subTab = controlledSubTab ?? internalSubTab;
  const setSubTab = (next: WmsSubTab) => {
    if (onSubTabChange) onSubTabChange(next);
    else setInternalSubTab(next);
  };

  // Step 1 ASN Form State
  const initialCat = defaultCategoryForZone(zoneId);
  const [category, setCategory] = useState(() => initialCat);
  const [productGroup, setProductGroup] = useState(() => initialCat);
  const [asnCode, setAsnCode] = useState(() =>
    generateStandardLotCode(
      initialCat,
      todayISO(),
      nextLotSequenceForDay(pallets, initialCat, todayISO())
    )
  );
  const [poCode, setPoCode] = useState(() => `PO-2026-${Math.floor(1000 + Math.random() * 8999)}`);
  const [skuCode, setSkuCode] = useState(() => `${initialCat}-SP-001`);
  const [plannedExpiry, setPlannedExpiry] = useState('');
  const [supplier, setSupplier] = useState('');
  const [itemName, setItemName] = useState('');
  const [expectedQty, setExpectedQty] = useState('120');
  const [palletCount, setPalletCount] = useState('2');
  const [unit, setUnit] = useState('thùng');
  const [unitWeight, setUnitWeight] = useState('8');
  const [unitVolume, setUnitVolume] = useState('0.04');
  const [price, setPrice] = useState('180000');
  const [dock, setDock] = useState('Bãi nhập (IN)');
  const [eta] = useState(nowLocalISO());
  const [storageType, setStorageType] = useState<StorageType>(
    zoneId === 'cold' ? 'cold' : zoneId === 'material' ? 'fragile' : 'normal'
  );
  const [asnMsg, setAsnMsg] = useState<string | null>(null);
  const [selectedProductKey, setSelectedProductKey] = useState<string>('');
  const [linkedPalletIds, setLinkedPalletIds] = useState<string[]>([]);
  const lastAppliedBatchTsRef = useRef<number | null>(null);

  // Step 2-4 Active ASN Selection
  const [activeAsnId, setActiveAsnId] = useState<string | null>(asns[0]?.id ?? null);
  const activeAsn = asns.find((a) => a.id === activeAsnId) || asns[0] || null;
  const [pdaScanInput, setPdaScanInput] = useState('');
  const [pdaScanFeedback, setPdaScanFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 5 Put-away 2-Layer Scan State
  const [selectedPutAwayId, setSelectedPutAwayId] = useState<string | null>(null);
  const [pickRow, setPickRow] = useState<number | ''>('');
  const [pickCol, setPickCol] = useState<number | ''>('');
  const [pickLvl, setPickLvl] = useState<number | ''>('');
  const [scanLpnInput, setScanLpnInput] = useState('');
  const [scanSlotInput, setScanSlotInput] = useState('');
  const [putAwayFeedback, setPutAwayFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 7 Cycle Count State
  const [ccPalletId, setCcPalletId] = useState<string>('');
  const [ccAuditor, setCcAuditor] = useState('Phạm Văn Minh');
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>({});

  // Step 8 Traceability Search
  const [traceQuery, setTraceQuery] = useState('');

  const existingLotRecords = useMemo(
    () => [
      ...pallets,
      ...asns.map((a) => ({ lotNumber: a.lotNumber } as PalletRecord)),
    ],
    [pallets, asns]
  );

  const zoneCategories = useMemo(() => getCategoriesForZone(zoneId), [zoneId]);
  const isCategoryOutsideZone = Boolean(
    category && !zoneCategories.some((c) => c.code === category)
  );

  const existingSkus = useMemo(() => {
    const list: string[] = [];
    pallets.forEach((p) => {
      if (p.skuCode) list.push(p.skuCode);
    });
    asns.forEach((a) => {
      if (a.skuCode) list.push(a.skuCode);
    });
    return list;
  }, [pallets, asns]);

  const palletProductOptions = useMemo<PalletProductOption[]>(() => {
    const recentIds = new Set(recentPalletBatch?.ids || []);
    const pendingMap = new Map<string, PalletRecord[]>();
    const templateMap = new Map<string, PalletRecord[]>();

    pallets.forEach((p) => {
      if (palletStatus(p).out || p.staged) return;
      const baseKey =
        (p.skuCode || '').trim().toUpperCase() || p.name.trim().toLowerCase();
      if (!baseKey) return;

      if (p.putAwayVerified === false) {
        if (p.asnCode) return;
        const list = pendingMap.get(baseKey) || [];
        list.push(p);
        pendingMap.set(baseKey, list);
      } else {
        const list = templateMap.get(baseKey) || [];
        list.push(p);
        templateMap.set(baseKey, list);
      }
    });

    const buildGroupOptions = (
      sourceMap: Map<string, PalletRecord[]>,
      isPending: boolean
    ): PalletProductOption[] => {
      const list: PalletProductOption[] = [];
      sourceMap.forEach((items, baseKey) => {
        let representative = items[items.length - 1];
        let maxCreatedAtMs = 0;
        let totalQty = 0;
        let isRecent = false;
        items.forEach((item) => {
          totalQty += item.qty;
          const ts = typeof item.createdAtMs === 'number' ? item.createdAtMs : 0;
          if (ts >= maxCreatedAtMs) {
            maxCreatedAtMs = ts;
            representative = item;
          }
          if (recentIds.has(item.id)) {
            isRecent = true;
          }
        });
        const palletCodes = Array.from(
          new Set(items.map((item) => item.parentBatch || item.code).filter(Boolean))
        ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        list.push({
          key: `${isPending ? 'pending' : 'tpl'}::${baseKey}`,
          representative,
          palletCodes,
          palletCount: items.length,
          totalQty,
          maxCreatedAtMs,
          isRecent,
          isPending,
          linkedPalletIds: isPending ? items.map((item) => item.id) : [],
        });
      });
      return list;
    };

    const options = [
      ...buildGroupOptions(pendingMap, true),
      ...buildGroupOptions(templateMap, false),
    ];

    options.sort((a, b) => {
      if (a.isPending !== b.isPending) return a.isPending ? -1 : 1;
      if (a.isRecent !== b.isRecent) return a.isRecent ? -1 : 1;
      return b.maxCreatedAtMs - a.maxCreatedAtMs;
    });
    return options;
  }, [pallets, zoneId, recentPalletBatch]);

  const recentBannerInfo = useMemo(() => {
    if (!recentPalletBatch || recentPalletBatch.ids.length === 0) return null;
    const idSet = new Set(recentPalletBatch.ids);
    const matched = pallets.filter((p) => idSet.has(p.id) && p.putAwayVerified === false && !p.asnCode);
    if (matched.length === 0) return null;
    const codes = Array.from(
      new Set(matched.map((p) => p.parentBatch || p.code).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return {
      count: matched.length,
      itemName: matched[0].name,
      codes,
    };
  }, [pallets, recentPalletBatch]);

  const applyProductOptionToStep1 = (opt: PalletProductOption) => {
    const rep = opt.representative;
    const nextCat = rep.category || defaultCategoryForZone(zoneId);
    const nextGroup = (rep.productGroup || deriveProductGroup(rep.name || nextCat)).toUpperCase();
    const today = todayISO();
    const nextSeq = nextLotSequenceForDay(existingLotRecords, nextGroup, today);
    const effSku = rep.skuCode || generateSkuCode(nextCat, rep.name || 'SP', existingSkus);

    setCategory(nextCat);
    setProductGroup(nextGroup);
    setSkuCode(effSku);
    setItemName(rep.name);
    setUnit(rep.unit || 'thùng');
    setUnitWeight(String(rep.unitWeight ?? 0));
    setPrice(String(rep.price ?? 0));
    setPlannedExpiry(zoneId === 'cold' ? rep.expiry || '' : '');
    setStorageType(
      rep.storageType ||
        (zoneId === 'cold' ? 'cold' : zoneId === 'material' ? 'fragile' : 'normal')
    );
    setSupplier(rep.company || rep.delivererName || '');
    setExpectedQty(String(Math.max(1, opt.totalQty)));
    setPalletCount(String(Math.max(1, opt.palletCount)));
    setLinkedPalletIds(opt.isPending ? [...opt.linkedPalletIds] : []);
    setAsnCode(generateStandardLotCode(nextGroup, today, nextSeq));
    setAsnMsg(null);
  };

  const resetStep1FormManual = () => {
    const defCat = defaultCategoryForZone(zoneId);
    const today = todayISO();
    const seq = nextLotSequenceForDay(existingLotRecords, defCat, today);
    setCategory(defCat);
    setProductGroup(defCat);
    setSkuCode(`${defCat}-SP-001`);
    setItemName('');
    setSupplier('');
    setPlannedExpiry('');
    setExpectedQty('120');
    setPalletCount('2');
    setLinkedPalletIds([]);
    setUnit('thùng');
    setUnitWeight('8');
    setPrice('180000');
    setStorageType(zoneId === 'cold' ? 'cold' : zoneId === 'material' ? 'fragile' : 'normal');
    setAsnCode(generateStandardLotCode(defCat, today, seq));
    setAsnMsg(null);
  };

  const handleSelectProductFromManager = (nextKey: string) => {
    setSelectedProductKey(nextKey);
    if (!nextKey) {
      resetStep1FormManual();
      return;
    }
    const found = palletProductOptions.find((o) => o.key === nextKey);
    if (found) {
      applyProductOptionToStep1(found);
    }
  };

  useEffect(() => {
    const zoneCats = getCategoriesForZone(zoneId);
    const defCat = defaultCategoryForZone(zoneId);
    const today = todayISO();
    const seq = nextLotSequenceForDay(existingLotRecords, defCat, today);
    setStorageType(zoneId === 'cold' ? 'cold' : zoneId === 'material' ? 'fragile' : 'normal');
    if (zoneId !== 'cold') setPlannedExpiry('');
    setDock('Bãi nhập (IN)');
    if (!zoneCats.some((c) => c.code === category)) {
      setCategory(defCat);
      setProductGroup(defCat);
      setAsnCode(generateStandardLotCode(defCat, today, seq));
      setSkuCode(generateSkuCode(defCat, itemName || 'SP', existingSkus));
    }
    setSelectedProductKey('');
    setLinkedPalletIds([]);
    lastAppliedBatchTsRef.current = null;
    setActiveAsnId(asns[0]?.id ?? null);
    setSelectedPutAwayId(null);
    setPickRow('');
    setPickCol('');
    setPickLvl('');
    setScanSlotInput('');
    setPutAwayFeedback(null);
    setPdaScanFeedback(null);
  }, [zoneId]);

  useEffect(() => {
    if (!recentPalletBatch) {
      lastAppliedBatchTsRef.current = null;
      return;
    }
    if (lastAppliedBatchTsRef.current === recentPalletBatch.createdAt) return;
    const recentOpt =
      palletProductOptions.find((o) => o.isPending && o.isRecent) ||
      palletProductOptions.find((o) => o.isRecent);
    if (!recentOpt) return;
    lastAppliedBatchTsRef.current = recentPalletBatch.createdAt;
    setSelectedProductKey(recentOpt.key);
    applyProductOptionToStep1(recentOpt);
  }, [recentPalletBatch, palletProductOptions]);

  const handleGenerateSku = (nextCat?: string, nextName?: string) => {
    const catToUse = nextCat || category;
    const nameToUse = nextName ?? itemName;
    const generated = generateSkuCode(catToUse, nameToUse || 'SP', existingSkus);
    setSkuCode(generated);
    if (!productGroup.trim()) {
      setProductGroup(deriveProductGroup(nameToUse || catToUse));
    }
    return generated;
  };

  const handleCreateAsn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemName.trim()) {
      setAsnMsg('Vui lòng nhập tên sản phẩm.');
      return;
    }
    if (zoneId === 'cold' && !plannedExpiry.trim()) {
      setAsnMsg('Khu C (FEFO) bắt buộc nhập Hạn sử dụng dự kiến.');
      return;
    }
    const validLinkedIds = linkedPalletIds.filter((id) =>
      pallets.some(
        (p) =>
          p.id === id &&
          !palletStatus(p).out &&
          !p.staged &&
          p.putAwayVerified === false &&
          !p.asnCode
      )
    );
    const linkedPalletsNow = validLinkedIds
      .map((id) => pallets.find((p) => p.id === id))
      .filter((p): p is PalletRecord => Boolean(p));

    const qtyNum =
      linkedPalletsNow.length > 0
        ? Math.max(
            1,
            linkedPalletsNow.reduce((sum, p) => sum + (p.qty || 0), 0)
          )
        : Math.max(1, parseInt(expectedQty, 10) || 1);
    const pCount =
      linkedPalletsNow.length > 0
        ? linkedPalletsNow.length
        : Math.max(1, parseInt(palletCount, 10) || 1);
    const effGroup = (productGroup.trim() || category || deriveProductGroup(itemName)).toUpperCase();
    const effSku = skuCode.trim() || generateSkuCode(category, itemName, existingSkus);
    const mfg = todayISO();
    const seq = nextLotSequenceForDay(pallets, effGroup, mfg);
    const effLot = asnCode.trim() || generateStandardLotCode(effGroup, mfg, seq);
    const effExpiry = zoneId === 'cold' ? plannedExpiry : '';
    const gs1 = buildGs1128Payload({
      skuCode: effSku,
      categoryCode: category,
      lotNumber: effLot,
      expiryDate: effExpiry,
      itemName,
    });

    const newAsn: AsnRecord = {
      id: `asn_${Date.now()}`,
      asnCode: effLot,
      poCode: poCode.trim() || `PO-${Date.now().toString().slice(-4)}`,
      skuCode: effSku,
      category,
      gs1Barcode: gs1.hri,
      supplier: supplier.trim() || 'Nhà cung cấp nội địa',
      productGroup: effGroup,
      itemName: itemName.trim(),
      expectedQty: qtyNum,
      palletCount: pCount,
      unit: unit.trim() || 'thùng',
      unitWeight: parseFloat(unitWeight) || 0,
      unitVolume: parseFloat(unitVolume) || 0,
      price: Math.max(0, parseFloat(price) || 0),
      dock,
      eta,
      storageType,
      truckPlate: '',
      sealCode: '',
      stage: 'scheduled',
      outerCondition: 'ok',
      anomalyNote: '',
      anomalyPhotos: [],
      qcInspector: '',
      lotNumber: effLot,
      supplierLot: '',
      mfgDate: mfg,
      expiryDate: effExpiry,
      passedQty: qtyNum,
      failedQty: 0,
      lpnList: [],
      scannedLpns: [],
      varianceConfirmed: false,
      createdPalletIds: validLinkedIds,
      putAwayDoneIds: [],
    };
    onAddAsn(newAsn);
    setActiveAsnId(newAsn.id);
    const nextLotSeq = nextLotSequenceForDay(
      [...existingLotRecords, { lotNumber: effLot } as PalletRecord],
      category,
      mfg
    );
    setAsnCode(generateStandardLotCode(category, mfg, nextLotSeq));
    setPoCode(`PO-2026-${Math.floor(1000 + Math.random() * 8999)}`);
    setSkuCode(generateSkuCode(category, '', [...existingSkus, effSku]));
    setSupplier('');
    setProductGroup(category);
    setItemName('');
    setPlannedExpiry('');
    setSelectedProductKey('');
    setLinkedPalletIds([]);
    setAsnMsg(
      validLinkedIds.length > 0
        ? `Đã tạo lô ${effLot} và gắn ${validLinkedIds.length} pallet chờ nhập · SKU ${effSku}`
        : `Đã tạo lô ${effLot} · SKU ${effSku} · GS1-128: ${gs1.hri}`
    );
  };

  const handleAnomalyPhoto = async (
    e: React.ChangeEvent<HTMLInputElement>,
    asn: AsnRecord
  ) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const added: UploadedFileItem[] = [];
    for (const f of files) {
      try {
        added.push({ name: f.name, dataUrl: await fileToDataURLCompressed(f) });
      } catch {
        // ignore
      }
    }
    onUpdateAsn({
      ...asn,
      anomalyPhotos: [...asn.anomalyPhotos, ...added],
    });
    e.target.value = '';
  };

  const handleGenerateLpnsAndConfirmQc = (asn: AsnRecord) => {
    if (!asn.lotNumber.trim() || (zoneId === 'cold' && !asn.expiryDate)) {
      setPdaScanFeedback({
        text:
          zoneId === 'cold'
            ? 'Bước 3 yêu cầu nhập đầy đủ Mã lô và Hạn sử dụng (HSD) trước khi in tem LPN.'
            : 'Bước 3 yêu cầu nhập Mã lô trước khi in tem LPN.',
        ok: false,
      });
      return;
    }
    const baseTag = asn.asnCode.replace(/[^A-Za-z0-9]/g, '').slice(-4);
    const totalLpns = asn.palletCount + (asn.failedQty > 0 ? 1 : 0);
    const lpns: string[] = [];
    for (let i = 1; i <= totalLpns; i++) {
      lpns.push(['LPN', baseTag, String(i).padStart(2, '0')].filter(Boolean).join('-'));
    }
    onUpdateAsn({
      ...asn,
      stage: 'qc_done',
      lpnList: lpns,
      scannedLpns: [],
      varianceConfirmed: false,
    });
    setPdaScanFeedback({
      text: `Đã phê duyệt QC lô ${asn.lotNumber} và xuất lệnh in ${lpns.length} tem mã vạch LPN.`,
      ok: true,
    });
  };

  const handleScanLpn = (asn: AsnRecord, codeToScan: string) => {
    const clean = codeToScan.trim().toUpperCase();
    if (!clean) return;
    const match = asn.lpnList.find((l) => l.toUpperCase() === clean);
    if (!match) {
      setPdaScanFeedback({
        text: `Lỗi PDA: Tem ${clean} không thuộc phiếu ${asn.asnCode}!`,
        ok: false,
      });
      return;
    }
    if (asn.scannedLpns.includes(match)) {
      setPdaScanFeedback({
        text: `Tem ${match} đã được quét trước đó.`,
        ok: false,
      });
      return;
    }
    const nextScanned = [...asn.scannedLpns, match];
    onUpdateAsn({ ...asn, scannedLpns: nextScanned });
    setPdaScanInput('');
    setPdaScanFeedback({
      text: `PDA xác nhận thực nhập ${match} (${nextScanned.length}/${asn.lpnList.length})`,
      ok: true,
    });
  };

  const handleFinalizeInboundReceipt = (asn: AsnRecord) => {
    const actualTotal = asn.passedQty + asn.failedQty;
    const hasVariance =
      actualTotal !== asn.expectedQty ||
      asn.scannedLpns.length !== asn.lpnList.length;

    if (hasVariance && !asn.varianceConfirmed) {
      setPdaScanFeedback({
        text: `Cảnh báo sai lệch: Đã quét ${asn.scannedLpns.length}/${asn.lpnList.length} LPN hoặc SL thực tế (${actualTotal}) khác ASN (${asn.expectedQty}). Cần tích xác nhận phê duyệt sai lệch!`,
        ok: false,
      });
      return;
    }

    const today = todayISO();
    const effGroup = (asn.productGroup || deriveProductGroup(asn.itemName)).toUpperCase();
    const effCategory = asn.category || defaultCategoryForZone(zoneId);
    const effSku = asn.skuCode || generateSkuCode(effCategory, asn.itemName, existingSkus);
    const effGs1 = buildGs1128Payload({
      skuCode: effSku,
      categoryCode: effCategory,
      lotNumber: asn.lotNumber,
      expiryDate: asn.expiryDate,
      itemName: asn.itemName,
    }).hri;
    const maxCreatedAtMs = pallets.reduce(
      (mx, p) => (typeof p.createdAtMs === 'number' && p.createdAtMs > mx ? p.createdAtMs : mx),
      0
    );
    const baseCreatedAtMs = Math.max(Date.now(), maxCreatedAtMs + 1);

    const linkedExisting = (asn.createdPalletIds || [])
      .map((id) => pallets.find((p) => p.id === id))
      .filter((p): p is PalletRecord => Boolean(p));

    if (linkedExisting.length > 0) {
      const passCount = linkedExisting.length;
      const qtyPer = Math.floor(asn.passedQty / passCount);
      let rem = asn.passedQty % passCount;
      const updatedLinked: PalletRecord[] = linkedExisting.map((orig, i) => {
        const subQty = qtyPer + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
        const lpn =
          asn.lpnList[i] ||
          orig.lpnCode ||
          ['LPN', orig.code, String(i + 1)].filter(Boolean).join('-');
        return {
          ...orig,
          skuCode: effSku,
          category: effCategory,
          gs1Barcode: effGs1,
          productGroup: effGroup,
          lpnCode: lpn,
          lotNumber: asn.lotNumber,
          supplierLot: asn.supplierLot,
          mfgDate: asn.mfgDate,
          name: asn.itemName,
          qty: subQty,
          unit: asn.unit,
          price: asn.price,
          unitWeight: asn.unitWeight,
          expiry: asn.expiryDate,
          delivererName: asn.supplier || orig.delivererName,
          truckPlate: asn.truckPlate || orig.truckPlate,
          company: asn.supplier || orig.company,
          qcStatus: 'available',
          qcInspector: asn.qcInspector,
          storageType: asn.storageType,
          asnCode: asn.asnCode,
          putAwayVerified: false,
          slotIndex: undefined,
          slotLocked: false,
          movementHistory: [
            ...(orig.movementHistory || []),
            {
              id: `mv_${Date.now()}_${i}`,
              time: nowLocalISO().replace('T', ' '),
              action: 'QC_PASSED',
              fromLoc: asn.dock,
              toLoc: 'Staging Area',
              actor: asn.qcInspector,
              note: `Đạt QC · SKU ${effSku} · Mã lô ${asn.lotNumber} · Tem ${lpn}`,
            },
          ],
        };
      });

      const createdQuarantine: PalletRecord[] = [];
      if (asn.failedQty > 0) {
        const qBaseCode = linkedExisting[0].parentBatch || linkedExisting[0].code;
        const qLpn =
          asn.lpnList[passCount] || ['LPN', qBaseCode, 'Q'].filter(Boolean).join('-');
        createdQuarantine.push({
          id: `p_${baseCreatedAtMs}_q_${Math.random().toString(36).slice(2, 6)}`,
          code: [qBaseCode, 'Q'].filter(Boolean).join('-'),
          createdAtMs: baseCreatedAtMs + passCount,
          skuCode: effSku,
          category: effCategory,
          gs1Barcode: effGs1,
          lpnCode: qLpn,
          productGroup: effGroup,
          lotNumber: asn.lotNumber,
          supplierLot: asn.supplierLot,
          mfgDate: asn.mfgDate,
          name: `${asn.itemName} (Biệt trữ QC)`,
          dateIn: today,
          dateOut: '',
          qty: asn.failedQty,
          unit: asn.unit,
          price: asn.price,
          unitWeight: asn.unitWeight,
          expiry: asn.expiryDate,
          note: `Hàng không đạt QC từ ${asn.asnCode}`,
          receiverName: 'Thủ kho ca trực',
          delivererName: asn.supplier,
          truckPlate: asn.truckPlate,
          company: asn.supplier,
          qcStatus: 'quarantine',
          qcInspector: asn.qcInspector,
          storageType: asn.storageType,
          asnCode: asn.asnCode,
          putAwayVerified: false,
          movementHistory: [
            {
              id: `mv_${Date.now()}_q`,
              time: nowLocalISO().replace('T', ' '),
              action: 'QC_QUARANTINE',
              fromLoc: 'Staging Area',
              toLoc: 'Khu Biệt Trữ',
              actor: asn.qcInspector,
              note: `Tách biệt trữ ${asn.failedQty} ${asn.unit} lỗi`,
            },
          ],
        });
      }

      onFinalizeAsnToPallets(
        {
          ...asn,
          stage: 'putaway_ready',
          createdPalletIds: [
            ...updatedLinked.map((p) => p.id),
            ...createdQuarantine.map((p) => p.id),
          ],
        },
        createdQuarantine,
        updatedLinked
      );
      setSubTab('putaway');
      return;
    }

    const created: PalletRecord[] = [];
    const codePrefix = 'PL';
    const asnTail = asn.asnCode
      .slice(-4)
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .trim();
    const baseCode = [codePrefix, asnTail].filter(Boolean).join('-');
    const passCount = Math.max(1, asn.palletCount);
    const qtyPer = Math.floor(asn.passedQty / passCount);
    let rem = asn.passedQty % passCount;

    for (let i = 0; i < passCount; i++) {
      const subQty = qtyPer + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      const lpn = asn.lpnList[i] || ['LPN', baseCode, String(i + 1)].filter(Boolean).join('-');
      created.push({
        id: `p_${baseCreatedAtMs}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        code: passCount > 1 ? [baseCode, String(i + 1)].filter(Boolean).join('-') : baseCode,
        createdAtMs: baseCreatedAtMs + i,
        parentBatch: passCount > 1 ? baseCode : undefined,
        batchIndex: passCount > 1 ? `${i + 1}/${passCount}` : undefined,
        skuCode: effSku,
        category: effCategory,
        gs1Barcode: effGs1,
        productGroup: effGroup,
        lpnCode: lpn,
        lotNumber: asn.lotNumber,
        supplierLot: asn.supplierLot,
        mfgDate: asn.mfgDate,
        name: asn.itemName,
        dateIn: today,
        dateOut: '',
        qty: subQty,
        unit: asn.unit,
        price: asn.price,
        unitWeight: asn.unitWeight,
        expiry: asn.expiryDate,
        note: `Nhập theo ${asn.asnCode} · SKU ${effSku}`,
        receiverName: 'Thủ kho ca trực',
        delivererName: asn.supplier,
        truckPlate: asn.truckPlate,
        company: asn.supplier,
        qcStatus: 'available',
        qcInspector: asn.qcInspector,
        storageType: asn.storageType,
        asnCode: asn.asnCode,
        putAwayVerified: false,
        movementHistory: [
          {
            id: `mv_${Date.now()}_${i}`,
            time: nowLocalISO().replace('T', ' '),
            action: 'QC_PASSED',
            fromLoc: asn.dock,
            toLoc: 'Staging Area',
            actor: asn.qcInspector,
            note: `Đạt QC · SKU ${effSku} · Mã lô ${asn.lotNumber} · Tem ${lpn}`,
          },
        ],
      });
    }

    if (asn.failedQty > 0) {
      const qLpn = asn.lpnList[passCount] || ['LPN', baseCode, 'Q'].filter(Boolean).join('-');
      created.push({
        id: `p_${baseCreatedAtMs}_q_${Math.random().toString(36).slice(2, 6)}`,
        code: [baseCode, 'Q'].filter(Boolean).join('-'),
        createdAtMs: baseCreatedAtMs + passCount,
        skuCode: effSku,
        category: effCategory,
        gs1Barcode: effGs1,
        lpnCode: qLpn,
        productGroup: effGroup,
        lotNumber: asn.lotNumber,
        supplierLot: asn.supplierLot,
        mfgDate: asn.mfgDate,
        name: `${asn.itemName} (Biệt trữ QC)`,
        dateIn: today,
        dateOut: '',
        qty: asn.failedQty,
        unit: asn.unit,
        price: asn.price,
        unitWeight: asn.unitWeight,
        expiry: asn.expiryDate,
        note: `Hàng không đạt QC từ ${asn.asnCode}`,
        receiverName: 'Thủ kho ca trực',
        delivererName: asn.supplier,
        truckPlate: asn.truckPlate,
        company: asn.supplier,
        qcStatus: 'quarantine',
        qcInspector: asn.qcInspector,
        storageType: asn.storageType,
        asnCode: asn.asnCode,
        putAwayVerified: false,
        movementHistory: [
          {
            id: `mv_${Date.now()}_q`,
            time: nowLocalISO().replace('T', ' '),
            action: 'QC_QUARANTINE',
            fromLoc: 'Staging Area',
            toLoc: 'Khu Biệt Trữ',
            actor: asn.qcInspector,
            note: `Tách biệt trữ ${asn.failedQty} ${asn.unit} lỗi`,
          },
        ],
      });
    }

    onFinalizeAsnToPallets(
      {
        ...asn,
        stage: 'putaway_ready',
        createdPalletIds: created.map((c) => c.id),
      },
      created
    );
    setSubTab('putaway');
  };

  // Step 5 Put-away list
  const asnStageByCode = useMemo(
    () => new Map(asns.map((a) => [a.asnCode, a.stage])),
    [asns]
  );
  const pendingPutAwayPallets = pallets.filter((p) => {
    if (palletStatus(p).out || p.staged || p.putAwayVerified !== false) return false;
    if (!p.asnCode) return false;
    const st = asnStageByCode.get(p.asnCode);
    return !st || st === 'putaway_ready' || st === 'completed';
  });
  const activePutAwayPallet =
    pendingPutAwayPallets.find((p) => p.id === selectedPutAwayId) ||
    pendingPutAwayPallets[0] ||
    null;

  const putAwayAbcResult = useMemo(() => {
    if (!activePutAwayPallet) return abcResult;
    return computeAbcClassification(
      pallets.map((p) =>
        p.id === activePutAwayPallet.id ? { ...p, putAwayVerified: true } : p
      )
    );
  }, [pallets, activePutAwayPallet, abcResult]);

  const activePutAwayAbc = activePutAwayPallet
    ? putAwayAbcResult.classMap.get(activePutAwayPallet.id) || 'B'
    : 'B';

  const occupiedPutAwaySlots = useMemo(() => {
    const map = new Map<number, PalletRecord>();
    const palletById = new Map(pallets.map((p) => [p.id, p]));
    slotAssignments.forEach((sIdx, pid) => {
      if (activePutAwayPallet && pid === activePutAwayPallet.id) return;
      const pal = palletById.get(pid);
      if (!pal || pal.putAwayVerified === false) return;
      map.set(sIdx, pal);
    });
    return map;
  }, [pallets, slotAssignments, activePutAwayPallet]);

  const availablePutAwaySlots = useMemo(() => {
    const list: Array<{
      slotIdx: number;
      row: number;
      col: number;
      lvl: number;
      label: string;
    }> = [];
    if (layout.total <= 0) return list;
    for (let row = 0; row < layout.numRows; row++) {
      for (let col = 0; col < layout.perRow; col++) {
        for (let lvl = 0; lvl < layout.levels; lvl++) {
          const slotIdx = rclToSlotIndex(row, col, lvl, layout);
          if (!occupiedPutAwaySlots.has(slotIdx)) {
            list.push({ slotIdx, row, col, lvl, label: locLabel(row, col, lvl, zoneId) });
          }
        }
      }
    }
    return list;
  }, [layout, occupiedPutAwaySlots, zoneId]);

  const availableRows = useMemo(() => {
    const set = new Set<number>();
    for (const s of availablePutAwaySlots) set.add(s.row);
    return Array.from(set).sort((a, b) => a - b);
  }, [availablePutAwaySlots]);

  const availableCols = useMemo(() => {
    const set = new Set<number>();
    for (const s of availablePutAwaySlots) {
      if (pickRow === '' || s.row === pickRow) set.add(s.col);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [availablePutAwaySlots, pickRow]);

  const availableLvls = useMemo(() => {
    const set = new Set<number>();
    for (const s of availablePutAwaySlots) {
      if ((pickRow === '' || s.row === pickRow) && (pickCol === '' || s.col === pickCol)) {
        set.add(s.lvl);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [availablePutAwaySlots, pickRow, pickCol]);

  const recommendedPutAwaySlot = useMemo(() => {
    if (!activePutAwayPallet || layout.total <= 0) return null;
    const occupiedSet = new Set<number>(occupiedPutAwaySlots.keys());
    const opt = suggestEmptyPutAwaySlotForPallet(
      pallets,
      activePutAwayPallet.id,
      layout,
      zoneId,
      occupiedSet
    );
    if (typeof opt !== 'number') return null;
    const { row, col, lvl } = slotIndexToRCL(opt, layout);
    return { slotIdx: opt, label: locLabel(row, col, lvl, zoneId), warning: null as string | null };
  }, [activePutAwayPallet, layout, occupiedPutAwaySlots, pallets, zoneId]);

  useEffect(() => {
    setPickRow('');
    setPickCol('');
    setPickLvl('');
    setScanLpnInput('');
    setScanSlotInput('');
  }, [activePutAwayPallet?.id]);

  useEffect(() => {
    if (!putAwayReturnNotice) return;
    setSelectedPutAwayId(null);
    setPickRow('');
    setPickCol('');
    setPickLvl('');
    setScanLpnInput('');
    setScanSlotInput('');
    setPutAwayFeedback({ text: putAwayReturnNotice.text, ok: true });
    onClearPutAwayReturnNotice?.();
  }, [putAwayReturnNotice, onClearPutAwayReturnNotice]);

  const chosenPutAwayTarget = useMemo(() => {
    if (
      pickRow === '' ||
      pickCol === '' ||
      pickLvl === '' ||
      layout.total <= 0 ||
      pickRow >= layout.numRows ||
      pickCol >= layout.perRow ||
      pickLvl >= layout.levels
    ) {
      return null;
    }
    const slotIdx = rclToSlotIndex(pickRow, pickCol, pickLvl, layout);
    const label = locLabel(pickRow, pickCol, pickLvl, zoneId);
    const occupiedBy = occupiedPutAwaySlots.get(slotIdx) || null;
    return { slotIdx, label, occupiedBy };
  }, [pickRow, pickCol, pickLvl, layout, occupiedPutAwaySlots, zoneId]);

  const isTargetOccupied = Boolean(chosenPutAwayTarget?.occupiedBy);
  const isCustomPutAwaySlot = Boolean(
    chosenPutAwayTarget &&
      recommendedPutAwaySlot &&
      chosenPutAwayTarget.slotIdx !== recommendedPutAwaySlot.slotIdx
  );

  const handleSelectPutAwaySlotIdx = (slotIdx: number | null) => {
    setPutAwayFeedback(null);
    if (slotIdx === null || layout.total <= 0) {
      setPickRow('');
      setPickCol('');
      setPickLvl('');
      return;
    }
    const { row, col, lvl } = slotIndexToRCL(slotIdx, layout);
    setPickRow(row);
    setPickCol(col);
    setPickLvl(lvl);
  };

  const handleVerifyTwoLayerPutAway = () => {
    if (!activePutAwayPallet) return;
    if (!chosenPutAwayTarget) {
      setPutAwayFeedback({
        text: 'Vui lòng chọn vị trí kệ đích cụ thể (Dãy · Khoang · Tầng) trước khi xác nhận!',
        ok: false,
      });
      return;
    }
    if (chosenPutAwayTarget.occupiedBy) {
      setPutAwayFeedback({
        text: `Ô kệ ${chosenPutAwayTarget.label} hiện đã có hàng (${chosenPutAwayTarget.occupiedBy.code}). Vui lòng chọn ô kệ trống!`,
        ok: false,
      });
      return;
    }
    const expectedLpn = (activePutAwayPallet.lpnCode || activePutAwayPallet.code).toUpperCase();
    const expectedSlot = chosenPutAwayTarget.label.toUpperCase();

    if (scanLpnInput.trim().toUpperCase() !== expectedLpn) {
      setPutAwayFeedback({
        text: `Sai lớp 1: Mã LPN quét (${scanLpnInput || 'trống'}) không khớp chỉ dẫn ${expectedLpn}!`,
        ok: false,
      });
      return;
    }
    if (scanSlotInput.trim().toUpperCase() !== expectedSlot) {
      setPutAwayFeedback({
        text: `Sai lớp 2: Mã ô kệ quét (${scanSlotInput || 'trống'}) không khớp vị trí đã chọn ${expectedSlot}!`,
        ok: false,
      });
      return;
    }

    setPutAwayFeedback({
      text: isCustomPutAwaySlot
        ? `Xác nhận 2 lớp thành công (Khác gợi ý)! Đã khóa ${expectedLpn} tại ${expectedSlot}.`
        : `Xác nhận 2 lớp thành công! Xe nâng 3D đang đưa ${expectedLpn} lên kệ ${expectedSlot}.`,
      ok: true,
    });
    setScanLpnInput('');
    setScanSlotInput('');
    setPickRow('');
    setPickCol('');
    setPickLvl('');
    onConfirmPutAway3D(
      activePutAwayPallet.id,
      chosenPutAwayTarget.slotIdx,
      'Lái xe nâng (PDA)',
      isCustomPutAwaySlot
    );
  };

  // Step 7 Cycle Count Handlers
  const inStockPallets = pallets.filter(
    (p) => !palletStatus(p).out && !p.staged && p.putAwayVerified !== false
  );

  const handleCreateCycleCount = () => {
    const target = inStockPallets.find((p) => p.id === ccPalletId) || inStockPallets[0];
    if (!target) return;
    const sIdx = slotAssignments.get(target.id);
    const locStr =
      typeof sIdx === 'number' && layout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
            return locLabel(row, col, lvl, zoneId);
          })()
        : 'Ngoài kệ';

    onAddCycleCount({
      id: `cc_${Date.now()}`,
      createdAt: nowLocalISO().replace('T', ' '),
      palletId: target.id,
      palletCode: target.code,
      lpnCode: target.lpnCode || target.code,
      lotNumber: target.lotNumber || '—',
      itemName: target.name,
      locationCode: locStr,
      bookQty: target.qty,
      countedQty: null,
      status: 'pending',
      auditor: ccAuditor.trim() || 'Nhân viên kiểm kê',
      note: 'Kiểm đếm mù định kỳ (Blind Count)',
    });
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

  // Step 8 Bidirectional Traceability Lookup
  const traceMatches = useMemo(() => {
    const q = traceQuery.trim().toLowerCase();
    if (!q) return { pallets: [], ios: [] };
    const matchedPallets = pallets.filter(
      (p) =>
        p.code.toLowerCase().includes(q) ||
        (p.skuCode || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.gs1Barcode || '').toLowerCase().includes(q) ||
        (p.lotNumber || '').toLowerCase().includes(q) ||
        (p.lpnCode || '').toLowerCase().includes(q) ||
        (p.asnCode || '').toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q)
    );
    const matchedCodes = new Set(matchedPallets.map((p) => p.code));
    const matchedIos = ioRecords.filter(
      (r) =>
        r.truck.toLowerCase().includes(q) ||
        r.cont.toLowerCase().includes(q) ||
        r.person.toLowerCase().includes(q) ||
        r.palletsInfo.some(
          (pi) =>
            matchedCodes.has(pi.code) ||
            (pi.lotNumber || '').toLowerCase().includes(q) ||
            (pi.lpnCode || '').toLowerCase().includes(q)
        )
    );
    return { pallets: matchedPallets, ios: matchedIos };
  }, [traceQuery, pallets, ioRecords]);

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
            Quy trình WMS &amp; Quản lí lô hàng
          </h2>
          <p className="text-xs text-[#64748b] mt-1">
            Vật lý đi đến đâu, dữ liệu cập nhật theo thời gian thực qua quét mã LPN / PDA từ ASN đến Put-away, Cycle Count và Truy xuất 2 chiều.
          </p>
        </div>

        {/* Sub-navigation tabs */}
        <div className="flex flex-wrap items-center gap-1 bg-white p-1 border border-[#dbe3ec]">
          {(
            [
              ['asn', '1-2. ASN & Tiếp nhận'],
              ['qc_lpn', '3-4. QC, Mã lô & LPN'],
              ['putaway', `5. Put-away 2 lớp (${pendingPutAwayPallets.length})`],
              ['cycle', '7. Kiểm kê mù'],
              ['trace_sop', '8. Truy xuất & SOP'],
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

      {/* ===================== SUB-TAB 1: ASN & RECEIVING ===================== */}
      {subTab === 'asn' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {recentBannerInfo && (
            <div className="lg:col-span-12 bg-[#ecfdf5] border border-[#a7f3d0] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#065f46] font-medium">
                <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                <span>
                  Vừa tạo <strong>{recentBannerInfo.count}</strong> pallet:{' '}
                  <span className="font-mono-tabular">
                    {recentBannerInfo.codes.length === 0
                      ? '—'
                      : recentBannerInfo.codes.length === 1
                      ? recentBannerInfo.codes[0]
                      : recentBannerInfo.codes.length === 2
                      ? `${recentBannerInfo.codes[0]}, ${recentBannerInfo.codes[1]}`
                      : `${recentBannerInfo.codes[0]} → ${recentBannerInfo.codes[recentBannerInfo.codes.length - 1]}`}
                  </span>{' '}
                  - <strong>{recentBannerInfo.itemName}</strong> ở Quản lý Pallet. Hãy chọn/điền
                  thông tin để chạy quy trình WMS.
                </span>
              </div>
              {onClearRecentPalletBatch && (
                <button
                  type="button"
                  onClick={onClearRecentPalletBatch}
                  className="px-2.5 py-1 rounded border border-[#a7f3d0] bg-white hover:bg-[#f0fdf4] text-[11px] font-semibold text-[#065f46] cursor-pointer"
                >
                  Đóng
                </button>
              )}
            </div>
          )}

          <form
            onSubmit={handleCreateAsn}
            className="lg:col-span-5 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Bước 1: Khởi tạo thông báo nhập hàng trước (ASN / PO)
            </h3>

            <div className="bg-[#f8fafc] border border-[#dbe3ec] rounded-lg p-3">
              <label className="block text-[11px] font-medium text-[#0f766e] mb-1">
                Chọn sản phẩm từ Quản lý Pallet
              </label>
              <select
                value={selectedProductKey}
                onChange={(e) => handleSelectProductFromManager(e.target.value)}
                className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
              >
                <option value="">-- Nhập sản phẩm mới --</option>
                {palletProductOptions.map((opt) => {
                  const codes = opt.palletCodes;
                  const codeLabel =
                    codes.length === 0
                      ? '—'
                      : codes.length === 1
                      ? codes[0]
                      : codes.length === 2
                      ? `${codes[0]}, ${codes[1]}`
                      : `${codes[0]} → ${codes[codes.length - 1]}`;
                  return (
                    <option key={opt.key} value={opt.key}>
                      {codeLabel} - {opt.representative.name}
                      {opt.isPending ? ' · Chờ nhập kho' : ' · Mẫu SP'}
                      {opt.isRecent ? ' (Mới tạo)' : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Mã lô hàng</label>
                <input
                  type="text"
                  value={asnCode}
                  onChange={(e) => setAsnCode(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Mã SKU</label>
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={skuCode}
                    onChange={(e) => setSkuCode(e.target.value.toUpperCase())}
                    placeholder="VD: NL-PVC-001"
                    className="flex-1 min-w-0 bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                  />
                  <button
                    type="button"
                    onClick={() => handleGenerateSku()}
                    className="bg-[#f1f5f9] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2 text-[11px] font-medium text-[#0f766e] whitespace-nowrap cursor-pointer"
                    title="Tự tạo mã SKU theo phân loại & tên sản phẩm"
                  >
                    Tạo SKU
                  </button>
                </div>
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] text-[#64748b] mb-1">Tên sản phẩm</label>
                <input
                  type="text"
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  placeholder="VD: Hạt nhựa nguyên sinh PVC"
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Phân loại hàng hóa</label>
                <select
                  value={category}
                  onChange={(e) => {
                    const nextCat = e.target.value;
                    const today = todayISO();
                    const nextSeq = nextLotSequenceForDay(existingLotRecords, nextCat, today);
                    setCategory(nextCat);
                    setProductGroup(nextCat);
                    setAsnCode(generateStandardLotCode(nextCat, today, nextSeq));
                    setSkuCode(generateSkuCode(nextCat, itemName || 'SP', existingSkus));
                  }}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                >
                  {isCategoryOutsideZone && (
                    <option value={category} disabled>
                      {getCategoryLabel(category)} (ngoài khu)
                    </option>
                  )}
                  {zoneCategories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.label}
                    </option>
                  ))}
                </select>
                <div className="text-[10px] text-[#64748b] mt-1">
                  {ZONE_CATEGORY_HINT[zoneId]}
                </div>
                {isCategoryOutsideZone && (
                  <div className="text-[11px] text-[#b45309] bg-[#fffbeb] border border-[#fde68a] px-2 py-1 mt-1 rounded">
                    Phân loại này không thuộc quy tắc khu hiện tại
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Nhóm SP (Mã lô)</label>
                <input
                  type="text"
                  value={productGroup}
                  onChange={(e) => {
                    const nextGrp = e.target.value.toUpperCase();
                    const effGrp = nextGrp.trim() || category;
                    const today = todayISO();
                    const nextSeq = nextLotSequenceForDay(existingLotRecords, effGrp, today);
                    setProductGroup(nextGrp);
                    setAsnCode(generateStandardLotCode(effGrp, today, nextSeq));
                  }}
                  placeholder="VD: PVC"
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Nhà cung cấp</label>
                <input
                  type="text"
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                  placeholder="VD: Công ty CP Thực phẩm Á Châu"
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                />
              </div>
              {zoneId === 'cold' && (
                <div>
                  <label className="block text-[11px] text-[#64748b] mb-1">
                    Hạn sử dụng dự kiến
                    <span className="text-[#dc2626] font-semibold"> * (bắt buộc FEFO)</span>
                  </label>
                  <input
                    type="date"
                    value={plannedExpiry}
                    onChange={(e) => setPlannedExpiry(e.target.value)}
                    required
                    className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                  />
                </div>
              )}
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">SL dự kiến</label>
                <input
                  type="number"
                  min={1}
                  value={expectedQty}
                  readOnly={linkedPalletIds.length > 0}
                  onChange={(e) => setExpectedQty(e.target.value)}
                  className={`w-full border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular ${
                    linkedPalletIds.length > 0
                      ? 'bg-[#e2e8f0]/60 text-[#475569] cursor-not-allowed'
                      : 'bg-[#f8fafc] text-[#0f172a]'
                  }`}
                />
                {linkedPalletIds.length > 0 && (
                  <div className="text-[10px] text-[#0f766e] mt-1">
                    Lấy từ pallet đã tạo ở Quản lý Pallet
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Số pallet dự kiến</label>
                <input
                  type="number"
                  min={1}
                  value={palletCount}
                  readOnly={linkedPalletIds.length > 0}
                  onChange={(e) => setPalletCount(e.target.value)}
                  className={`w-full border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular ${
                    linkedPalletIds.length > 0
                      ? 'bg-[#e2e8f0]/60 text-[#475569] cursor-not-allowed'
                      : 'bg-[#f8fafc] text-[#0f172a]'
                  }`}
                />
                {linkedPalletIds.length > 0 && (
                  <div className="text-[10px] text-[#0f766e] mt-1">
                    Lấy từ pallet đã tạo ở Quản lý Pallet
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Điều kiện bảo quản</label>
                <select
                  value={storageType}
                  onChange={(e) => setStorageType(e.target.value as StorageType)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                >
                  <option value="normal">Khu A</option>
                  <option value="fragile">Khu B</option>
                  <option value="cold">Khu C</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Khối lượng / ĐVT (kg)</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={unitWeight}
                  onChange={(e) => setUnitWeight(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Đơn giá / ĐVT (VNĐ)</label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748b] mb-1">Thể tích / ĐVT (m³)</label>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  value={unitVolume}
                  onChange={(e) => setUnitVolume(e.target.value)}
                  className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
              </div>
            </div>

            <div className="bg-[#f8fafc] border border-[#e2e8f0] p-3 text-xs font-mono-tabular text-[#475569] flex justify-between">
              <span>
                Dự tính tải:{' '}
                <b className="text-[#0f172a]">
                  {((parseInt(expectedQty, 10) || 0) * (parseFloat(unitWeight) || 0)).toLocaleString('vi-VN')} kg
                </b>
              </span>
              <span>
                Thể tích:{' '}
                <b className="text-[#0f766e]">
                  {((parseInt(expectedQty, 10) || 0) * (parseFloat(unitVolume) || 0)).toFixed(2)} m³
                </b>
              </span>
            </div>

            <button
              type="submit"
              className="w-full bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Khởi tạo ASN &amp; Khóa lịch cửa nhập
            </button>
            {asnMsg && <div className="text-xs text-[#15803d]">{asnMsg}</div>}
          </form>

          {/* Step 2 Receiving & Staging List */}
          <div className="lg:col-span-7 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Bước 2: Tiếp nhận xe tại cửa nhập &amp; Đưa xuống Staging Area
            </h3>
            <div className="space-y-3">
              {asns.map((asn) => {
                const totalW = asn.expectedQty * asn.unitWeight;
                const totalV = asn.expectedQty * asn.unitVolume;
                return (
                  <div
                    key={asn.id}
                    className={`border p-4 space-y-3 ${
                      asn.id === activeAsn?.id
                        ? 'border-[#0f766e] bg-[#f1f5f9]'
                        : 'border-[#dbe3ec] bg-[#f8fafc]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-mono-tabular text-xs">
                        <span className="text-sm font-semibold text-[#0f172a]">{asn.asnCode}</span>
                        <span className="text-[#64748b]"> · SKU: <b className="text-[#0f766e]">{asn.skuCode || asn.poCode}</b> · </span>
                        <span className="text-[#0f766e] font-medium">{asn.dock}</span>
                      </div>
                      <span className="text-xs font-mono-tabular text-[#0284c7]">
                        {asn.stage === 'scheduled' && 'Chờ xe cập bến'}
                        {asn.stage === 'staging' && 'Đang tại Staging Area (Chờ QC)'}
                        {asn.stage === 'qc_done' && 'Đã QC · Đang quét tem LPN'}
                        {asn.stage === 'putaway_ready' && 'Sẵn sàng Put-away lên kệ'}
                        {asn.stage === 'completed' && 'Đã cất kệ hoàn tất'}
                      </span>
                    </div>

                    <div className="text-xs text-[#334155] flex flex-wrap items-center gap-2">
                      <b className="text-[#0f172a]">{asn.itemName}</b>
                      {asn.category && (
                        <span className="text-[11px] bg-white border border-[#cbd5e1] px-1.5 py-0.5 rounded text-[#475569]">
                          {getCategoryLabel(asn.category)}
                        </span>
                      )}
                      <span className="text-[#64748b]">— {asn.supplier}</span>
                    </div>
                    {asn.gs1Barcode && (
                      <div className="text-[11px] font-mono-tabular text-[#0f766e] bg-white border border-[#dbe3ec] px-2 py-1 rounded truncate">
                        GS1-128: {asn.gs1Barcode}
                      </div>
                    )}
                    <div className="text-xs font-mono-tabular text-[#64748b] flex flex-wrap gap-4">
                      <span>
                        SL kế hoạch: <b className="text-[#0f172a]">{asn.expectedQty} {asn.unit}</b> ({asn.palletCount} pallet)
                      </span>
                      <span>KL: {totalW.toLocaleString('vi-VN')} kg</span>
                      <span>TT: {totalV.toFixed(2)} m³</span>
                      {asn.truckPlate && <span>Xe: {asn.truckPlate}</span>}
                    </div>

                    {asn.stage === 'scheduled' && (
                      <div className="pt-2 border-t border-[#e2e8f0] space-y-2.5">
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <span className="text-[#475569]">Kiểm tra ngoại quan:</span>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              checked={asn.outerCondition === 'ok'}
                              onChange={() => onUpdateAsn({ ...asn, outerCondition: 'ok' })}
                              className="accent-[#15803d]"
                            />
                            <span>Nguyên vẹn đạt chuẩn</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#b45309]">
                            <input
                              type="radio"
                              checked={asn.outerCondition === 'damaged'}
                              onChange={() => onUpdateAsn({ ...asn, outerCondition: 'damaged' })}
                              className="accent-[#b45309]"
                            />
                            <span>Có dấu hiệu hư hỏng / ẩm rách</span>
                          </label>
                        </div>

                        {asn.outerCondition === 'damaged' && (
                          <div className="bg-[#fffbeb] border border-[#b45309]/40 p-3 space-y-2">
                            <input
                              type="text"
                              value={asn.anomalyNote}
                              onChange={(e) =>
                                onUpdateAsn({ ...asn, anomalyNote: e.target.value })
                              }
                              placeholder="Mô tả biên bản bất thường ngoại quan..."
                              className="w-full bg-white border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-1.5 bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1 text-xs cursor-pointer">
                                <span>Chụp / tải ảnh hiện trường PDA</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  multiple
                                  onChange={(e) => handleAnomalyPhoto(e, asn)}
                                  className="hidden"
                                />
                              </label>
                              {asn.anomalyPhotos.map((ph, idx) => (
                                <img
                                  key={idx}
                                  src={ph.dataUrl}
                                  alt={ph.name}
                                  onClick={() => onOpenImage(ph.dataUrl)}
                                  className="w-9 h-9 object-cover border border-[#cbd5e1] cursor-pointer"
                                />
                              ))}
                            </div>
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            onUpdateAsn({ ...asn, stage: 'staging' });
                            setActiveAsnId(asn.id);
                            setSubTab('qc_lpn');
                          }}
                          className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Truck className="w-3.5 h-3.5" />
                          Xác nhận xe cập bến &amp; Dỡ xuống Staging Area
                        </button>
                      </div>
                    )}

                    {asn.stage !== 'scheduled' && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveAsnId(asn.id);
                            setSubTab(asn.stage === 'putaway_ready' ? 'putaway' : 'qc_lpn');
                          }}
                          className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#0f766e] px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Mở xử lý bước tiếp theo</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ===================== SUB-TAB 2: QC, LOT & LPN PDA SCAN ===================== */}
      {subTab === 'qc_lpn' && (
        <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e8f0] pb-3">
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Bước 3 &amp; 4: Kiểm tra QC, Định danh Mã lô, In tem LPN &amp; Quét PDA thực nhập
            </h3>
            <select
              value={activeAsn?.id || ''}
              onChange={(e) => setActiveAsnId(e.target.value)}
              className="bg-[#f8fafc] border border-[#cbd5e1] px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
            >
              {asns.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.asnCode} — {a.itemName}
                </option>
              ))}
            </select>
          </div>

          {activeAsn ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Step 3: QC & Lot Assignment */}
              <div className="lg:col-span-5 space-y-3 border border-[#dbe3ec] bg-[#f8fafc] p-4">
                <div className="text-xs font-semibold text-[#0284c7]">
                  Bước 3: Định danh Mã lô (Lot/Batch) &amp; Phân luồng QC
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] text-[#64748b]">
                        Mã lô chuẩn (Nhóm SP + YYMMDD + STT · VD: PVC-261215-001)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const grp = (
                            activeAsn.productGroup || deriveProductGroup(activeAsn.itemName)
                          ).toUpperCase();
                          const mfg = activeAsn.mfgDate || todayISO();
                          const seq = nextLotSequenceForDay(pallets, grp, mfg);
                          onUpdateAsn({
                            ...activeAsn,
                            productGroup: grp,
                            lotNumber: generateStandardLotCode(grp, mfg, seq),
                          });
                        }}
                        className="text-[11px] text-[#0f766e] hover:underline cursor-pointer"
                      >
                        Sinh mã lô chuẩn
                      </button>
                    </div>
                    <input
                      type="text"
                      value={activeAsn.lotNumber}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, lotNumber: e.target.value.toUpperCase() })
                      }
                      className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#64748b] mb-1">Ngày sản xuất (NSX)</label>
                    <input
                      type="date"
                      value={activeAsn.mfgDate}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, mfgDate: e.target.value })
                      }
                      className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                    />
                  </div>
                  {zoneId === 'cold' && (
                    <div>
                      <label className="block text-[11px] text-[#64748b] mb-1">Hạn sử dụng (HSD)</label>
                      <input
                        type="date"
                        value={activeAsn.expiryDate}
                        onChange={(e) =>
                          onUpdateAsn({ ...activeAsn, expiryDate: e.target.value })
                        }
                        className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-[11px] text-[#64748b] mb-1">
                      SL Đạt chuẩn (Available)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={activeAsn.passedQty}
                      onChange={(e) =>
                        onUpdateAsn({
                          ...activeAsn,
                          passedQty: Math.max(0, parseInt(e.target.value, 10) || 0),
                        })
                      }
                      className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#15803d]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#64748b] mb-1">
                      SL Lỗi tách biệt trữ (Quarantine)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={activeAsn.failedQty}
                      onChange={(e) =>
                        onUpdateAsn({
                          ...activeAsn,
                          failedQty: Math.max(0, parseInt(e.target.value, 10) || 0),
                        })
                      }
                      className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#b91c1c]"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#64748b] mb-1">Nhân viên kiểm định QC</label>
                    <input
                      type="text"
                      value={activeAsn.qcInspector}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, qcInspector: e.target.value })
                      }
                      placeholder="Nhập tên nhân viên kiểm định QC..."
                      className="w-full bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleGenerateLpnsAndConfirmQc(activeAsn)}
                  className="w-full bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <QrCode className="w-4 h-4" />
                  Phê duyệt QC &amp; In tem nhãn mã vạch LPN
                </button>
              </div>

              {/* Step 4: Printed LPN Labels & PDA Scan */}
              <div className="lg:col-span-7 space-y-4 border border-[#dbe3ec] bg-[#f8fafc] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#0f766e]">
                    Bước 4: Tem LPN (License Plate Number) &amp; Quét PDA thực nhập
                  </div>
                  <span className="font-mono-tabular text-xs text-[#334155]">
                    Tiến độ PDA: {activeAsn.scannedLpns.length} / {activeAsn.lpnList.length} tem
                  </span>
                </div>

                {activeAsn.lpnList.length > 0 ? (
                  <>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={pdaScanInput}
                        onChange={(e) => setPdaScanInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleScanLpn(activeAsn, pdaScanInput);
                          }
                        }}
                        placeholder="Nhập hoặc quét mã LPN trên PDA (VD: LPN-...)"
                        className="flex-1 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                      />
                      <button
                        type="button"
                        onClick={() => handleScanLpn(activeAsn, pdaScanInput)}
                        className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ScanBarcode className="w-4 h-4" />
                        Quét PDA
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {activeAsn.lpnList.map((lpn, idx) => {
                        const isScanned = activeAsn.scannedLpns.includes(lpn);
                        const isQuarantine =
                          activeAsn.failedQty > 0 && idx === activeAsn.lpnList.length - 1;
                        return (
                          <div
                            key={lpn}
                            className={`border p-3 space-y-2 ${
                              isScanned
                                ? 'border-[#15803d] bg-[#f0fdf4]'
                                : 'border-[#dbe3ec] bg-[#f1f5f9]'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs font-mono-tabular">
                              <span className="font-bold text-[#0f172a]">{lpn}</span>
                              <span
                                className={
                                  isQuarantine ? 'text-[#b91c1c]' : 'text-[#15803d]'
                                }
                              >
                                {isQuarantine ? 'Quarantine' : 'Available'}
                              </span>
                            </div>
                            <Gs1BarcodeSvg
                              skuCode={activeAsn.skuCode || activeAsn.poCode}
                              categoryCode={activeAsn.category || defaultCategoryForZone(zoneId)}
                              lotNumber={activeAsn.lotNumber}
                              expiryDate={activeAsn.expiryDate}
                              itemName={activeAsn.itemName}
                              compact
                              showDownload
                            />
                            <div className="text-[11px] font-mono-tabular text-[#64748b]">
                              SKU: {activeAsn.skuCode || activeAsn.poCode} · Lô: {activeAsn.lotNumber}
                              {activeAsn.expiryDate ? ` · HSD: ${fmtDate(activeAsn.expiryDate)}` : ''}
                            </div>
                            <button
                              type="button"
                              disabled={isScanned}
                              onClick={() => handleScanLpn(activeAsn, lpn)}
                              className={`w-full py-1 text-[11px] font-medium cursor-pointer ${
                                isScanned
                                  ? 'bg-[#15803d]/20 text-[#15803d] cursor-default'
                                  : 'bg-[#e2e8f0] hover:bg-[#0f766e] hover:text-white text-[#0f172a]'
                              }`}
                            >
                              {isScanned ? 'Đã quét xác nhận thực nhập' : 'Mô phỏng quét PDA tem này'}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {/* Variance check */}
                    {(activeAsn.passedQty + activeAsn.failedQty !== activeAsn.expectedQty ||
                      activeAsn.scannedLpns.length !== activeAsn.lpnList.length) && (
                      <div className="bg-[#fffbeb] border border-[#b45309]/50 p-3 text-xs space-y-2">
                        <div className="flex items-center gap-2 text-[#b45309] font-medium">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>
                            Cảnh báo sai lệch thực nhập so với ASN ({activeAsn.expectedQty} {activeAsn.unit} /{' '}
                            {activeAsn.lpnList.length} LPN)
                          </span>
                        </div>
                        <label className="inline-flex items-center gap-2 text-[#0f172a] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeAsn.varianceConfirmed}
                            onChange={(e) =>
                              onUpdateAsn({
                                ...activeAsn,
                                varianceConfirmed: e.target.checked,
                              })
                            }
                            className="accent-[#b45309]"
                          />
                          <span>Quản lý kho xác nhận nguyên nhân &amp; phê duyệt chênh lệch</span>
                        </label>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={activeAsn.stage === 'putaway_ready' || activeAsn.stage === 'completed'}
                      onClick={() => handleFinalizeInboundReceipt(activeAsn)}
                      className="w-full bg-[#0f766e] hover:bg-[#0d9488] disabled:opacity-40 text-white font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <PackageCheck className="w-4 h-4" />
                      Chốt phiếu nhập kho &amp; Chuyển sang Put-away
                    </button>
                  </>
                ) : (
                  <div className="py-10 text-center text-xs text-[#64748b]">
                    Hãy hoàn thành Bước 3 bên trái để sinh tem nhãn mã vạch LPN cho lô hàng.
                  </div>
                )}

                {pdaScanFeedback && (
                  <div
                    className={`text-xs ${
                      pdaScanFeedback.ok ? 'text-[#15803d]' : 'text-[#b45309]'
                    }`}
                  >
                    {pdaScanFeedback.text}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[#64748b]">
              Chưa có phiếu ASN nào. Hãy tạo ở tab Bước 1-2.
            </div>
          )}
        </div>
      )}

      {/* ===================== SUB-TAB 3: PUT-AWAY 2-LAYER SCAN ===================== */}
      {subTab === 'putaway' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Pallet chờ cất hàng lên kệ (Staging Area)
            </h3>
            {pendingPutAwayPallets.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#64748b] border border-dashed border-[#dbe3ec]">
                Tất cả pallet đã được Put-away và xác nhận 2 lớp lên kệ.
              </div>
            ) : (
              <div className="space-y-2">
                {pendingPutAwayPallets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedPutAwayId(p.id);
                      setPutAwayFeedback(null);
                    }}
                    className={`w-full text-left p-3 border text-xs space-y-1 cursor-pointer ${
                      activePutAwayPallet?.id === p.id
                        ? 'border-[#0f766e] bg-[#f8fafc]'
                        : 'border-[#dbe3ec] bg-[#f8fafc]'
                    }`}
                  >
                    <div className="flex justify-between font-mono-tabular">
                      <span className="font-semibold text-[#0f766e]">
                        {p.lpnCode || p.code}
                      </span>
                      <span className="text-[#64748b]">{p.lotNumber}</span>
                    </div>
                    <div className="text-[#0f172a] font-medium">{p.name}</div>
                    <div className="text-[#64748b] font-mono-tabular">
                      {p.qty} {p.unit} · Bảo quản: {p.storageType || 'normal'}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Bước 5: Chỉ dẫn vị trí tối ưu &amp; Quét PDA xác nhận 2 lớp
            </h3>
            {activePutAwayPallet && layout.total > 0 ? (
              <div className="space-y-4">
                <div className="bg-[#f8fafc] border border-[#0284c7] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-[#64748b]">
                      Chọn vị trí kệ đích cụ thể ({zoneMeta.ruleTitle} · Nhóm{' '}
                      <span className="text-[#0f766e] font-semibold">{activePutAwayAbc}</span>):
                      {(() => {
                        const lotVal = putAwayAbcResult.lotValueMap?.get(activePutAwayPallet.id);
                        const lotPct = putAwayAbcResult.lotValuePctMap?.get(activePutAwayPallet.id);
                        if (typeof lotVal !== 'number' || typeof lotPct !== 'number') return null;
                        return (
                          <div className="text-[11px] font-mono-tabular text-[#475569] mt-0.5">
                            Giá trị lô: {lotVal.toLocaleString('vi-VN')} VNĐ ({lotPct.toFixed(1)}% tổng)
                          </div>
                        );
                      })()}
                    </div>
                    <span className="font-mono-tabular text-xs text-[#0284c7]">
                      LPN chỉ định: {activePutAwayPallet.lpnCode || activePutAwayPallet.code}
                    </span>
                  </div>

                  {availablePutAwaySlots.length === 0 ? (
                    <div className="text-xs text-[#b45309] bg-[#fffbeb] border border-[#fde68a] px-3 py-2">
                      Tất cả ô kệ trong kho hiện đang đầy. Vui lòng dọn bớt kệ hoặc tăng kích thước kho 3D.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={
                            chosenPutAwayTarget && !isTargetOccupied
                              ? String(chosenPutAwayTarget.slotIdx)
                              : ''
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            handleSelectPutAwaySlotIdx(val === '' ? null : Number(val));
                          }}
                          className="flex-1 min-w-[220px] bg-white border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                        >
                          <option value="">-- Chọn vị trí ô kệ trống cụ thể --</option>
                          {availablePutAwaySlots.map((slot) => (
                            <option key={slot.slotIdx} value={String(slot.slotIdx)}>
                              {slot.label} (Dãy {String(slot.row + 1).padStart(2, '0')} · Khoang {String(slot.col + 1).padStart(2, '0')} · Tầng {String(slot.lvl + 1).padStart(2, '0')})
                              {recommendedPutAwaySlot?.slotIdx === slot.slotIdx ? ' — Gợi ý tối ưu' : ''}
                            </option>
                          ))}
                        </select>
                        {recommendedPutAwaySlot && (
                          <button
                            type="button"
                            onClick={() => handleSelectPutAwaySlotIdx(recommendedPutAwaySlot.slotIdx)}
                            className="bg-white hover:bg-[#f1f5f9] border border-[#0284c7] px-2.5 py-2 text-[11px] font-medium text-[#0284c7] cursor-pointer whitespace-nowrap"
                          >
                            Dùng gợi ý ({recommendedPutAwaySlot.label})
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[10px] text-[#64748b] mb-1">Dãy kệ</label>
                          <select
                            value={pickRow === '' ? '' : String(pickRow)}
                            onChange={(e) => {
                              setPutAwayFeedback(null);
                              const nextRow = e.target.value === '' ? '' : Number(e.target.value);
                              setPickRow(nextRow);
                              const validCol =
                                pickCol !== '' &&
                                availablePutAwaySlots.some(
                                  (s) => (nextRow === '' || s.row === nextRow) && s.col === pickCol
                                );
                              const effCol = validCol ? pickCol : '';
                              if (!validCol) setPickCol('');
                              if (
                                pickLvl !== '' &&
                                !availablePutAwaySlots.some(
                                  (s) =>
                                    (nextRow === '' || s.row === nextRow) &&
                                    (effCol === '' || s.col === effCol) &&
                                    s.lvl === pickLvl
                                )
                              ) {
                                setPickLvl('');
                              }
                            }}
                            className="w-full bg-white border border-[#cbd5e1] px-2 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                          >
                            <option value="">-- Dãy --</option>
                            {availableRows.map((r) => (
                              <option key={r} value={String(r)}>
                                Dãy {String(r + 1).padStart(2, '0')}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] text-[#64748b] mb-1">Khoang</label>
                          <select
                            value={pickCol === '' ? '' : String(pickCol)}
                            onChange={(e) => {
                              setPutAwayFeedback(null);
                              const nextCol = e.target.value === '' ? '' : Number(e.target.value);
                              setPickCol(nextCol);
                              if (
                                pickLvl !== '' &&
                                !availablePutAwaySlots.some(
                                  (s) =>
                                    (pickRow === '' || s.row === pickRow) &&
                                    (nextCol === '' || s.col === nextCol) &&
                                    s.lvl === pickLvl
                                )
                              ) {
                                setPickLvl('');
                              }
                            }}
                            className="w-full bg-white border border-[#cbd5e1] px-2 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                          >
                            <option value="">-- Khoang --</option>
                            {availableCols.map((c) => (
                              <option key={c} value={String(c)}>
                                Khoang {String(c + 1).padStart(2, '0')}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] text-[#64748b] mb-1">Tầng</label>
                          <select
                            value={pickLvl === '' ? '' : String(pickLvl)}
                            onChange={(e) => {
                              setPutAwayFeedback(null);
                              setPickLvl(e.target.value === '' ? '' : Number(e.target.value));
                            }}
                            className="w-full bg-white border border-[#cbd5e1] px-2 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                          >
                            <option value="">-- Tầng --</option>
                            {availableLvls.map((l) => (
                              <option key={l} value={String(l)}>
                                Tầng {String(l + 1).padStart(2, '0')}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[#e2e8f0]">
                    {chosenPutAwayTarget ? (
                      <>
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono-tabular text-2xl font-bold ${
                              isTargetOccupied ? 'text-[#b45309]' : 'text-[#0f766e]'
                            }`}
                          >
                            {chosenPutAwayTarget.label}
                          </span>
                          {isCustomPutAwaySlot && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 border border-[#f59e0b] bg-[#fffbeb] text-[#b45309] rounded">
                              Khác gợi ý
                            </span>
                          )}
                        </div>
                        {isTargetOccupied && chosenPutAwayTarget.occupiedBy ? (
                          <span className="text-[11px] font-medium text-[#b45309]">
                            Ô kệ {chosenPutAwayTarget.label} hiện đã có hàng ({chosenPutAwayTarget.occupiedBy.code}) — chọn ô trống khác
                          </span>
                        ) : (
                          <span className="text-[11px] font-medium text-[#15803d]">
                            Ô kệ trống · Sẵn sàng đưa hàng lên kệ
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-xs text-[#64748b] italic">
                        Chưa chọn vị trí — hãy chọn ô kệ trống hoặc Dãy · Khoang · Tầng ở trên.
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] text-[#64748b] mb-1">
                      Lớp 1: Quét mã vạch trên Pallet (LPN)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={scanLpnInput}
                        onChange={(e) => setScanLpnInput(e.target.value)}
                        placeholder={activePutAwayPallet.lpnCode || activePutAwayPallet.code}
                        className="flex-1 bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setScanLpnInput(
                            activePutAwayPallet.lpnCode || activePutAwayPallet.code
                          )
                        }
                        className="bg-[#f1f5f9] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 text-[11px] text-[#334155] cursor-pointer"
                      >
                        Quét mẫu
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#64748b] mb-1">
                      Lớp 2: Quét mã vạch trên thanh kệ đích
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={scanSlotInput}
                        onChange={(e) => setScanSlotInput(e.target.value)}
                        placeholder={
                          chosenPutAwayTarget && !chosenPutAwayTarget.occupiedBy
                            ? chosenPutAwayTarget.label
                            : 'Chọn vị trí kệ ở trên trước'
                        }
                        className="flex-1 bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
                      />
                      <button
                        type="button"
                        disabled={!chosenPutAwayTarget || Boolean(chosenPutAwayTarget.occupiedBy)}
                        onClick={() => {
                          if (chosenPutAwayTarget && !chosenPutAwayTarget.occupiedBy) {
                            setScanSlotInput(chosenPutAwayTarget.label);
                          }
                        }}
                        className="bg-[#f1f5f9] hover:bg-[#e2e8f0] disabled:opacity-50 disabled:cursor-not-allowed border border-[#cbd5e1] px-2.5 text-[11px] text-[#334155] cursor-pointer"
                      >
                        Quét mẫu
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleVerifyTwoLayerPutAway}
                  className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-5 py-2.5 text-xs inline-flex items-center gap-2 cursor-pointer"
                >
                  <Truck className="w-4 h-4" />
                  Xác nhận 2 lớp &amp; Điều xe nâng 3D lên kệ
                </button>
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-[#64748b]">
                Chọn một pallet ở danh sách bên trái hoặc hoàn thành Bước 4 để thực hiện Put-away.
              </div>
            )}

            {putAwayFeedback && (
              <div
                className={`text-xs px-3 py-2 rounded-lg border font-medium ${
                  putAwayFeedback.ok
                    ? 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]'
                    : 'bg-[#fffbeb] border-[#fde68a] text-[#b45309]'
                }`}
              >
                {putAwayFeedback.text}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== SUB-TAB 4: CYCLE COUNT (BLIND COUNT) ===================== */}
      {subTab === 'cycle' && (
        <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0f766e]">
                Bước 7: Kiểm kê luân phiên định kỳ (Blind Count — Kiểm đếm mù)
              </h3>
              <p className="text-xs text-[#64748b] mt-0.5">
                Nhân viên không nhìn thấy số tồn sổ sách trên PDA khi nhập số đếm thực tế.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={ccPalletId}
                onChange={(e) => setCcPalletId(e.target.value)}
                className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
              >
                <option value="">Chọn pallet lập lịch kiểm kê...</option>
                {inStockPallets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} ({p.lotNumber || 'No Lot'}) — {p.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={ccAuditor}
                onChange={(e) => setCcAuditor(e.target.value)}
                placeholder="Nhân viên kiểm kê"
                className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a] w-36"
              />
              <button
                type="button"
                onClick={handleCreateCycleCount}
                className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                Tạo nhiệm vụ Cycle Count
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-[#dbe3ec]">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                  <th className="py-2.5 px-3">Vị trí</th>
                  <th className="py-2.5 px-3">LPN / Pallet</th>
                  <th className="py-2.5 px-3">Mã lô</th>
                  <th className="py-2.5 px-3">Mặt hàng</th>
                  <th className="py-2.5 px-3 text-right">Tồn sổ sách</th>
                  <th className="py-2.5 px-3 text-right">Đếm thực tế (PDA)</th>
                  <th className="py-2.5 px-3">Kết quả đối soát</th>
                  <th className="py-2.5 px-3">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e2e8f0]">
                {cycleCounts.map((cc) => {
                  const isPending = cc.status === 'pending';
                  const diff =
                    cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;
                  return (
                    <tr key={cc.id} className="hover:bg-[#0f766e]/[0.04]">
                      <td className="py-2.5 px-3 font-mono-tabular text-[#0f766e] font-semibold">
                        {cc.locationCode}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {cc.lpnCode} <span className="text-[#64748b]">({cc.palletCode})</span>
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#334155]">
                        {cc.lotNumber}
                      </td>
                      <td className="py-2.5 px-3 text-[#0f172a]">{cc.itemName}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-right">
                        {isPending ? (
                          <span className="text-[#64748b] inline-flex items-center gap-1">
                            <Lock className="w-3 h-3" /> Ẩn (Blind)
                          </span>
                        ) : (
                          cc.bookQty
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-right">
                        {isPending ? (
                          <input
                            type="number"
                            min={0}
                            value={ccCountInputs[cc.id] ?? ''}
                            onChange={(e) =>
                              setCcCountInputs((prev) => ({
                                ...prev,
                                [cc.id]: e.target.value,
                              }))
                            }
                            placeholder="Nhập SL..."
                            className="w-20 bg-[#f8fafc] border border-[#cbd5e1] px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
                          />
                        ) : (
                          cc.countedQty
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {cc.status === 'pending' && (
                          <span className="text-[#64748b]">Chờ đếm PDA</span>
                        )}
                        {cc.status === 'counted_match' && (
                          <span className="text-[#15803d]">Khớp sổ sách (0)</span>
                        )}
                        {cc.status === 'variance_pending' && (
                          <span className="text-[#b45309]">
                            Chênh lệch {diff! > 0 ? `+${diff}` : diff}
                          </span>
                        )}
                        {cc.status === 'approved' && (
                          <span className="text-[#0284c7]">Đã phê duyệt điều chỉnh</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {cc.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => handleSubmitBlindCount(cc)}
                            className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            Gửi kết quả PDA
                          </button>
                        )}
                        {cc.status === 'variance_pending' && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateCycleCount(
                                { ...cc, status: 'approved' },
                                cc.countedQty ?? undefined
                              )
                            }
                            className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            Phê duyệt điều chỉnh
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ===================== SUB-TAB 5: TRACEABILITY & SOP REFERENCE ===================== */}
      {subTab === 'trace_sop' && (
        <div className="space-y-6">
          {/* Bidirectional Traceability */}
          <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0f766e]">
                  Bước 8: Truy xuất nguồn gốc hai chiều tức thì
                </h3>
                <p className="text-xs text-[#64748b] mt-0.5">
                  Nhập Mã lô (LOT), Mã LPN, Mã Pallet, ASN hoặc Biển số xe / Cont để truy ngược từ đơn xuất về QC đầu vào hoặc từ lô về tất cả đơn đã giao.
                </p>
              </div>
              <div className="flex gap-2 w-full sm:w-96">
                <input
                  type="text"
                  value={traceQuery}
                  onChange={(e) => setTraceQuery(e.target.value)}
                  placeholder="LOT-2612-DL01, LPN-..., PL-0001, 51F-..."
                  className="flex-1 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                />
                <span className="inline-flex items-center px-2.5 bg-[#f8fafc] border border-[#cbd5e1] text-[#0f766e]">
                  <Search className="w-4 h-4" />
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#0284c7]">
                  Chuỗi Lô hàng / Pallet khớp ({traceMatches.pallets.length})
                </div>
                {traceMatches.pallets.map((p) => {
                  const sIdx = slotAssignments.get(p.id);
                  const st = palletStatus(p);
                  const locStr =
                    !st.out && typeof sIdx === 'number' && layout.total > 0
                      ? (() => {
                          const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
                          return locLabel(row, col, lvl, zoneId);
                        })()
                      : st.out
                      ? 'Đã xuất bến'
                      : 'Chưa lên kệ';
                  return (
                    <div
                      key={p.id}
                      className="border border-[#dbe3ec] bg-[#f8fafc] p-3.5 text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between font-mono-tabular">
                        <span className="font-semibold text-[#0f172a]">
                          {p.code} · {p.lpnCode || 'Chưa cấp LPN'}
                        </span>
                        <span className="text-[#0f766e] font-semibold">{locStr}</span>
                      </div>
                      <div className="text-[#334155] font-medium flex flex-wrap items-center gap-2">
                        <span>{p.name}</span>
                        {p.skuCode && (
                          <span className="font-mono-tabular text-[11px] text-[#0f766e]">
                            SKU: {p.skuCode}
                          </span>
                        )}
                        {p.category && (
                          <span className="text-[11px] text-[#64748b]">
                            ({getCategoryLabel(p.category)})
                          </span>
                        )}
                      </div>
                      <div className="font-mono-tabular text-[#64748b]">
                        Lô: <b className="text-[#0f172a]">{p.lotNumber || '—'}</b> · NSX:{' '}
                        {fmtDate(p.mfgDate)}
                        {p.expiry ? ` · HSD: ${fmtDate(p.expiry)}` : ''} · QC:{' '}
                        <b className="text-[#0f172a]">{p.qcInspector || '—'}</b>
                      </div>
                      {p.movementHistory && p.movementHistory.length > 0 && (
                        <div className="pt-2 border-t border-[#e2e8f0] space-y-1">
                          {p.movementHistory.map((m) => (
                            <div
                              key={m.id}
                              className="text-[11px] font-mono-tabular text-[#475569]"
                            >
                              <span className="text-[#0284c7]">{m.time}</span> · {m.fromLoc} →{' '}
                              {m.toLoc} ({m.actor}) {m.note ? `— ${m.note}` : ''}
                            </div>
                          ))}
                        </div>
                      )}
                      {!st.out && (
                        <button
                          type="button"
                          onClick={() => onLocateIn3D(p.id)}
                          className="text-[11px] text-[#0f766e] hover:underline cursor-pointer"
                        >
                          Mở định vị ô kệ trong Kho 3D →
                        </button>
                      )}
                    </div>
                  );
                })}
                {traceMatches.pallets.length === 0 && (
                  <div className="p-4 border border-dashed border-[#dbe3ec] text-xs text-[#64748b]">
                    Không tìm thấy lô / pallet khớp.
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#0f766e]">
                  Phiếu Xuất / Nhập liên quan ({traceMatches.ios.length})
                </div>
                {traceMatches.ios.map((r) => (
                  <div
                    key={r.id}
                    className="border border-[#dbe3ec] bg-[#f8fafc] p-3.5 text-xs space-y-1.5"
                  >
                    <div className="flex justify-between font-mono-tabular">
                      <span className="font-semibold text-[#0f766e]">
                        {r.type === 'out' ? 'Xuất kho' : 'Nhập kho'} ({r.strategy || 'MANUAL'})
                      </span>
                      <span className="text-[#64748b]">{r.time.replace('T', ' ')}</span>
                    </div>
                    <div className="font-mono-tabular text-[#0f172a]">
                      Xe: {r.truck || '—'} · Cont: {r.cont || '—'} · Người ký: {r.person}
                    </div>
                    <div className="font-mono-tabular text-[#64748b]">
                      Lô / Pallet: {r.palletsInfo.map((pi) => `${pi.code}${pi.lotNumber ? ` (${pi.lotNumber})` : ''}`).join(', ')}
                    </div>
                    <div className="font-mono-tabular text-[#334155]">
                      Giá trị: {fmtVND(r.totalVal)}
                    </div>
                  </div>
                ))}
                {traceMatches.ios.length === 0 && (
                  <div className="p-4 border border-dashed border-[#dbe3ec] text-xs text-[#64748b]">
                    Chưa có phiếu xuất/nhập liên quan từ khóa này.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* SOP-WMS-01 Coordination Reference */}
          <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a]">
              <BookOpen className="w-4 h-4 text-[#0f766e]" />
              <span>Bảng tổng hợp phối hợp thao tác kho &amp; hệ thống WMS (SOP-WMS-01 v1.0)</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="border border-[#dbe3ec] bg-[#f8fafc] p-3.5 space-y-1">
                <div className="font-semibold text-[#0f766e]">1. Cấu trúc mã lô chuẩn</div>
                <p className="font-mono-tabular text-[#0f172a]">PVC-261215-001</p>
                <p className="text-[#475569]">
                  Mã sản phẩm (PVC) + Ngày SX YYMMDD (261215) + Số thứ tự lô trong ngày (001).
                </p>
              </div>
              <div className="border border-[#dbe3ec] bg-[#f8fafc] p-3.5 space-y-1">
                <div className="font-semibold text-[#0f766e]">2. Nguyên tắc 3 kho chuyên biệt</div>
                <p className="text-[#475569]">
                  <b className="text-[#0f172a]">Khu A (FIFO):</b> từ cửa vào trong (khoang 01 → cuối), tầng theo ABC. Nhập trước xuất trước.{' '}
                  <b className="text-[#0f172a]">Khu B (LIFO):</b> từ cửa vào trong (khoang 01 → cuối), xếp theo trọng lượng: nặng dưới, nhẹ trên. Nhập sau xuất trước.{' '}
                  <b className="text-[#0f172a]">Khu C (FEFO):</b> HSD ngắn đặt gần cửa (khoang nhỏ), HSD xa đặt sâu hơn, tầng theo ABC.
                </p>
              </div>
              <div className="border border-[#dbe3ec] bg-[#f8fafc] p-3.5 space-y-1">
                <div className="font-semibold text-[#0f766e]">3. Phân nhóm ABC (Quy luật 80/20)</div>
                <p className="text-[#475569]">
                  <b className="text-[#0f766e]">Nhóm A</b> (10–20% SP, 70–80% giá trị): tầng giữa.{' '}
                  <b className="text-[#0284c7]">Nhóm B</b> (30% SP, 15–25% giá trị): tầng dưới.{' '}
                  <b className="text-[#0f172a]">Nhóm C</b> (50–60% SP, 5–10% giá trị): tầng trên.{' '}
                  <span className="text-[#64748b]">(Khu B không dùng ABC để chọn tầng.)</span>
                </p>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#dbe3ec]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                    <th className="py-2.5 px-3">Giai đoạn</th>
                    <th className="py-2.5 px-3">Thao tác thực tế tại kho</th>
                    <th className="py-2.5 px-3">Xử lý dữ liệu trên phần mềm WMS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e2e8f0] text-[#334155]">
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">1. Chuẩn bị nhập</td>
                    <td className="py-2.5 px-3">Nhận chứng từ từ NCC, bố trí cửa nhập và vùng đệm.</td>
                    <td className="py-2.5 px-3">Tiếp nhận PO/ASN, tính thể tích, lập kế hoạch nhân sự và cửa nhập.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">2. Tiếp nhận &amp; QC</td>
                    <td className="py-2.5 px-3">Dỡ hàng xuống Staging Area, kiểm ngoại quan, lấy mẫu.</td>
                    <td className="py-2.5 px-3">Ghi nhận QC, cấp mã lô và phân loại Available / Quarantine.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">3. Định danh &amp; Nhập</td>
                    <td className="py-2.5 px-3">In và dán tem LPN lên pallet/thùng, dùng PDA quét từng kiện.</td>
                    <td className="py-2.5 px-3">Đối chiếu thực nhập với ASN theo thời gian thực, cảnh báo sai lệch.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">4. Lưu trữ (Put-away)</td>
                    <td className="py-2.5 px-3">Đưa hàng lên kệ bằng xe nâng, quét xác nhận 2 lớp (LPN + ô kệ).</td>
                    <td className="py-2.5 px-3">Đề xuất ô kệ tối ưu, khóa tọa độ lưu trữ và cộng tồn khả dụng.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">5. Giám sát &amp; Kiểm kê</td>
                    <td className="py-2.5 px-3">Chuyển kệ nội bộ, thực hiện đếm hàng định kỳ qua PDA.</td>
                    <td className="py-2.5 px-3">Hiển thị bản đồ kho, cảnh báo cận date, khóa lô hết hạn, kiểm kê mù.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#0f766e]">6. Xuất &amp; Truy xuất</td>
                    <td className="py-2.5 px-3">Lấy hàng theo dẫn đường PDA, kiểm tra chống nhầm lô, xuất bến.</td>
                    <td className="py-2.5 px-3">Phân bổ xuất theo FEFO/FIFO, chặn quét sai lô, lưu vết 2 chiều.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
