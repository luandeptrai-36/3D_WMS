import React, { useEffect, useMemo, useState } from 'react';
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
  slotIndexToRCL,
  suggestPutAwaySlot,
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

interface WmsWorkflowTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  asns: AsnRecord[];
  cycleCounts: CycleCountTask[];
  ioRecords: IoRecord[];
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  onAddAsn: (asn: AsnRecord) => void;
  onUpdateAsn: (asn: AsnRecord) => void;
  onFinalizeAsnToPallets: (asn: AsnRecord, createdPallets: PalletRecord[]) => void;
  onConfirmPutAway3D: (
    palletId: string,
    targetSlot: number,
    actor: string
  ) => void;
  onAddCycleCount: (task: CycleCountTask) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onOpenImage: (src: string) => void;
  onLocateIn3D: (palletId: string) => void;
  onEnqueueMove: (cmd: Omit<PalletMoveCommand, 'id'>) => void;
}

type WmsSubTab = 'asn' | 'qc_lpn' | 'putaway' | 'cycle' | 'trace_sop';

/** Deterministic SVG barcode visual for LPN labels */
const BarcodeSvg: React.FC<{ value: string }> = ({ value }) => {
  const bars = useMemo(() => {
    const out: { x: number; w: number }[] = [];
    let x = 2;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      const w1 = (code % 3) + 1;
      const g1 = ((code >> 2) % 2) + 1;
      const w2 = ((code >> 4) % 2) + 1;
      out.push({ x, w: w1 });
      x += w1 + g1;
      out.push({ x, w: w2 });
      x += w2 + 2;
    }
    return { out, width: Math.max(80, x + 2) };
  }, [value]);

  return (
    <svg
      viewBox={`0 0 ${bars.width} 28`}
      className="h-7 w-full max-w-[170px] bg-white p-0.5"
      aria-label={`Mã vạch ${value}`}
    >
      {bars.out.map((b, idx) => (
        <rect key={idx} x={b.x} y={1} width={b.w} height={26} fill="#111417" />
      ))}
    </svg>
  );
};

export const WmsWorkflowTab: React.FC<WmsWorkflowTabProps> = ({
  zoneId,
  pallets,
  asns,
  cycleCounts,
  ioRecords,
  layout,
  slotAssignments,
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

  const [subTab, setSubTab] = useState<WmsSubTab>('asn');

  // Step 1 ASN Form State
  const [asnCode, setAsnCode] = useState(() => `ASN-2026-${Math.floor(100 + Math.random() * 899)}`);
  const [poCode, setPoCode] = useState(() => `PO-2026-${Math.floor(1000 + Math.random() * 8999)}`);
  const [supplier, setSupplier] = useState('');
  const [productGroup, setProductGroup] = useState('');
  const [itemName, setItemName] = useState('');
  const [expectedQty, setExpectedQty] = useState('120');
  const [palletCount, setPalletCount] = useState('2');
  const [unit, setUnit] = useState('thùng');
  const [unitWeight, setUnitWeight] = useState('8');
  const [unitVolume, setUnitVolume] = useState('0.04');
  const [price, setPrice] = useState('180000');
  const [dock, setDock] = useState(
    zoneId === 'cold' ? 'Dock 02' : zoneId === 'material' ? 'Dock 03' : 'Dock 01'
  );
  const [eta] = useState(nowLocalISO());
  const [storageType, setStorageType] = useState<StorageType>(zoneMeta.defaultStorageType);
  const [truckPlate, setTruckPlate] = useState('');
  const [sealCode, setSealCode] = useState('');
  const [asnMsg, setAsnMsg] = useState<string | null>(null);

  // Step 2-4 Active ASN Selection
  const [activeAsnId, setActiveAsnId] = useState<string | null>(asns[0]?.id ?? null);
  const activeAsn = asns.find((a) => a.id === activeAsnId) || asns[0] || null;
  const [pdaScanInput, setPdaScanInput] = useState('');
  const [pdaScanFeedback, setPdaScanFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 5 Put-away 2-Layer Scan State
  const [selectedPutAwayId, setSelectedPutAwayId] = useState<string | null>(null);
  const [scanLpnInput, setScanLpnInput] = useState('');
  const [scanSlotInput, setScanSlotInput] = useState('');
  const [putAwayFeedback, setPutAwayFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // Step 7 Cycle Count State
  const [ccPalletId, setCcPalletId] = useState<string>('');
  const [ccAuditor, setCcAuditor] = useState('Phạm Văn Minh');
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>({});

  // Step 8 Traceability Search
  const [traceQuery, setTraceQuery] = useState('');

  useEffect(() => {
    setStorageType(WAREHOUSE_ZONES[zoneId].defaultStorageType);
    setDock(zoneId === 'cold' ? 'Dock 02' : zoneId === 'material' ? 'Dock 03' : 'Dock 01');
    setActiveAsnId(asns[0]?.id ?? null);
    setSelectedPutAwayId(null);
    setPutAwayFeedback(null);
    setPdaScanFeedback(null);
  }, [zoneId]);

  const handleCreateAsn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplier.trim() || !itemName.trim()) {
      setAsnMsg('Vui lòng nhập nhà cung cấp và tên mặt hàng.');
      return;
    }
    const qtyNum = Math.max(1, parseInt(expectedQty, 10) || 1);
    const pCount = Math.max(1, parseInt(palletCount, 10) || 1);
    const effGroup = (productGroup.trim() || deriveProductGroup(itemName)).toUpperCase();
    const mfg = todayISO();
    const seq = nextLotSequenceForDay(pallets, effGroup, mfg);

    const newAsn: AsnRecord = {
      id: `asn_${Date.now()}`,
      asnCode: asnCode.trim() || `ASN-${Date.now().toString().slice(-4)}`,
      poCode: poCode.trim() || `PO-${Date.now().toString().slice(-4)}`,
      supplier: supplier.trim(),
      productGroup: effGroup,
      itemName: itemName.trim(),
      expectedQty: qtyNum,
      palletCount: pCount,
      unit: unit.trim() || 'thùng',
      unitWeight: parseFloat(unitWeight) || 0,
      unitVolume: parseFloat(unitVolume) || 0,
      price: parseFloat(price) || 0,
      dock,
      eta,
      storageType,
      truckPlate: truckPlate.trim(),
      sealCode: sealCode.trim(),
      stage: 'scheduled',
      outerCondition: 'ok',
      anomalyNote: '',
      anomalyPhotos: [],
      qcInspector: 'Trần Thị Mai (QC)',
      lotNumber: generateStandardLotCode(effGroup, mfg, seq),
      supplierLot: '',
      mfgDate: mfg,
      expiryDate: '',
      passedQty: qtyNum,
      failedQty: 0,
      lpnList: [],
      scannedLpns: [],
      varianceConfirmed: false,
      createdPalletIds: [],
      putAwayDoneIds: [],
    };
    onAddAsn(newAsn);
    setActiveAsnId(newAsn.id);
    setAsnCode(`ASN-2026-${Math.floor(100 + Math.random() * 899)}`);
    setPoCode(`PO-2026-${Math.floor(1000 + Math.random() * 8999)}`);
    setSupplier('');
    setProductGroup('');
    setItemName('');
    setTruckPlate('');
    setSealCode('');
    setAsnMsg(`Đã khởi tạo lịch nhập ${newAsn.asnCode} (${newAsn.lotNumber}) tại ${newAsn.dock}.`);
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
    if (!asn.lotNumber.trim() || !asn.expiryDate) {
      setPdaScanFeedback({
        text: 'Bước 3 yêu cầu nhập đầy đủ Mã lô và Hạn sử dụng (HSD) trước khi in tem LPN.',
        ok: false,
      });
      return;
    }
    const baseTag = asn.asnCode.replace(/[^A-Za-z0-9]/g, '').slice(-4);
    const totalLpns = asn.palletCount + (asn.failedQty > 0 ? 1 : 0);
    const lpns: string[] = [];
    for (let i = 1; i <= totalLpns; i++) {
      lpns.push(`LPN-${baseTag}-${String(i).padStart(2, '0')}`);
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
    const created: PalletRecord[] = [];
    const baseCode = `PL-${asn.asnCode.slice(-4)}`;
    const passCount = Math.max(1, asn.palletCount);
    const qtyPer = Math.floor(asn.passedQty / passCount);
    let rem = asn.passedQty % passCount;
    const effGroup = (asn.productGroup || deriveProductGroup(asn.itemName)).toUpperCase();

    for (let i = 0; i < passCount; i++) {
      const subQty = qtyPer + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      const lpn = asn.lpnList[i] || `LPN-${baseCode}-${i + 1}`;
      created.push({
        id: `p_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        code: passCount > 1 ? `${baseCode}-${i + 1}` : baseCode,
        parentBatch: passCount > 1 ? baseCode : undefined,
        batchIndex: passCount > 1 ? `${i + 1}/${passCount}` : undefined,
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
        note: `Nhập theo ${asn.asnCode} (${asn.poCode})`,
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
            note: `Đạt QC · Cấp mã lô ${asn.lotNumber} · Tem ${lpn}`,
          },
        ],
      });
    }

    if (asn.failedQty > 0) {
      const qLpn = asn.lpnList[passCount] || `LPN-${baseCode}-Q`;
      created.push({
        id: `p_${Date.now()}_q_${Math.random().toString(36).slice(2, 6)}`,
        code: `${baseCode}-Q`,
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
  const pendingPutAwayPallets = pallets.filter(
    (p) => !palletStatus(p).out && p.putAwayVerified === false
  );
  const activePutAwayPallet =
    pendingPutAwayPallets.find((p) => p.id === selectedPutAwayId) ||
    pendingPutAwayPallets[0] ||
    null;

  const activePutAwayAbc = activePutAwayPallet
    ? activePutAwayPallet.abcClass || abcResult.classMap.get(activePutAwayPallet.id) || 'B'
    : 'B';

  const recommendedPutAwaySlot = useMemo(() => {
    if (!activePutAwayPallet) return null;
    if (typeof activePutAwayPallet.slotIndex === 'number') {
      const { row, col, lvl } = slotIndexToRCL(activePutAwayPallet.slotIndex, layout);
      return { slotIdx: activePutAwayPallet.slotIndex, label: locLabel(row, col, lvl) };
    }
    const used = new Set<number>();
    slotAssignments.forEach((sIdx, pid) => {
      if (pid !== activePutAwayPallet.id) used.add(sIdx);
    });
    const opt = suggestPutAwaySlot(
      layout,
      used,
      activePutAwayPallet.storageType || zoneMeta.defaultStorageType,
      zoneMeta.rule,
      activePutAwayAbc
    );
    if (opt === null) return null;
    const { row, col, lvl } = slotIndexToRCL(opt, layout);
    return { slotIdx: opt, label: locLabel(row, col, lvl) };
  }, [activePutAwayPallet, activePutAwayAbc, slotAssignments, layout, zoneMeta]);

  const handleVerifyTwoLayerPutAway = () => {
    if (!activePutAwayPallet || !recommendedPutAwaySlot) return;
    const expectedLpn = (activePutAwayPallet.lpnCode || activePutAwayPallet.code).toUpperCase();
    const expectedSlot = recommendedPutAwaySlot.label.toUpperCase();

    if (scanLpnInput.trim().toUpperCase() !== expectedLpn) {
      setPutAwayFeedback({
        text: `Sai lớp 1: Mã LPN quét (${scanLpnInput || 'trống'}) không khớp chỉ dẫn ${expectedLpn}!`,
        ok: false,
      });
      return;
    }
    if (scanSlotInput.trim().toUpperCase() !== expectedSlot) {
      setPutAwayFeedback({
        text: `Sai lớp 2: Mã ô kệ quét (${scanSlotInput || 'trống'}) không khớp tọa độ đề xuất ${expectedSlot}!`,
        ok: false,
      });
      return;
    }

    setPutAwayFeedback({
      text: `Xác nhận 2 lớp thành công! Xe nâng 3D đang đưa ${expectedLpn} lên kệ ${expectedSlot}.`,
      ok: true,
    });
    setScanLpnInput('');
    setScanSlotInput('');
    onConfirmPutAway3D(
      activePutAwayPallet.id,
      recommendedPutAwaySlot.slotIdx,
      'Lái xe nâng (PDA)'
    );
  };

  // Step 7 Cycle Count Handlers
  const inStockPallets = pallets.filter((p) => !palletStatus(p).out);

  const handleCreateCycleCount = () => {
    const target = inStockPallets.find((p) => p.id === ccPalletId) || inStockPallets[0];
    if (!target) return;
    const sIdx = slotAssignments.get(target.id);
    const locStr =
      typeof sIdx === 'number' && layout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
            return locLabel(row, col, lvl);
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
          <h2 className="font-display text-2xl font-semibold text-[#e9e7e0]">
            Quy trình WMS &amp; Quản lý Lô hàng (SOP-WMS-01)
          </h2>
          <p className="text-xs text-[#8b9098] mt-1">
            Vật lý đi đến đâu, dữ liệu cập nhật theo thời gian thực qua quét mã LPN / PDA từ ASN đến Put-away, Cycle Count và Truy xuất 2 chiều.
          </p>
        </div>

        {/* Sub-navigation tabs */}
        <div className="flex flex-wrap items-center gap-1 bg-[#171b1f] p-1 border border-[#2d333b]">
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
                  ? 'bg-[#ff7a29] text-[#111417] font-semibold'
                  : 'text-[#9aa0a8] hover:text-white'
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
          <form
            onSubmit={handleCreateAsn}
            className="lg:col-span-5 bg-[#171b1f] border border-[#2d333b] p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-[#ff7a29]">
              Bước 1: Khởi tạo thông báo nhập hàng trước (ASN / PO)
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Mã ASN</label>
                <input
                  type="text"
                  value={asnCode}
                  onChange={(e) => setAsnCode(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Mã đơn hàng (PO)</label>
                <input
                  type="text"
                  value={poCode}
                  onChange={(e) => setPoCode(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] text-[#8b9098] mb-1">Nhà cung cấp</label>
                <input
                  type="text"
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                  placeholder="VD: Công ty CP Thực phẩm Á Châu"
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Nhóm SP (Mã lô)</label>
                <input
                  type="text"
                  value={productGroup}
                  onChange={(e) => setProductGroup(e.target.value.toUpperCase())}
                  placeholder="VD: PVC"
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Tên hàng hóa</label>
                <input
                  type="text"
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  placeholder="VD: Hạt nhựa PVC"
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">SL dự kiến</label>
                <input
                  type="number"
                  min={1}
                  value={expectedQty}
                  onChange={(e) => setExpectedQty(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Số pallet dự kiến</label>
                <input
                  type="number"
                  min={1}
                  value={palletCount}
                  onChange={(e) => setPalletCount(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Cửa nhập (Dock)</label>
                <select
                  value={dock}
                  onChange={(e) => setDock(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                >
                  <option value="Dock 01">Dock 01 (Cửa chính)</option>
                  <option value="Dock 02">Dock 02 (Kho lạnh)</option>
                  <option value="Dock 03">Dock 03 (Hàng nặng)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Điều kiện bảo quản</label>
                <select
                  value={storageType}
                  onChange={(e) => setStorageType(e.target.value as StorageType)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                >
                  <option value="normal">Kho thường (Gần cửa xuất)</option>
                  <option value="cold">Kho lạnh (Dãy sâu)</option>
                  <option value="fragile">Hàng dễ vỡ (Tầng thấp T1)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Khối lượng / ĐVT (kg)</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={unitWeight}
                  onChange={(e) => setUnitWeight(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Thể tích / ĐVT (m³)</label>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  value={unitVolume}
                  onChange={(e) => setUnitVolume(e.target.value)}
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Biển số xe dự kiến</label>
                <input
                  type="text"
                  value={truckPlate}
                  onChange={(e) => setTruckPlate(e.target.value)}
                  placeholder="51C-..."
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8b9098] mb-1">Số seal niêm phong</label>
                <input
                  type="text"
                  value={sealCode}
                  onChange={(e) => setSealCode(e.target.value)}
                  placeholder="SL-..."
                  className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
              </div>
            </div>

            <div className="bg-[#121518] border border-[#2a2f36] p-3 text-xs font-mono-tabular text-[#9aa0a8] flex justify-between">
              <span>
                Dự tính tải:{' '}
                <b className="text-[#e9e7e0]">
                  {((parseInt(expectedQty, 10) || 0) * (parseFloat(unitWeight) || 0)).toLocaleString('vi-VN')} kg
                </b>
              </span>
              <span>
                Thể tích:{' '}
                <b className="text-[#ff7a29]">
                  {((parseInt(expectedQty, 10) || 0) * (parseFloat(unitVolume) || 0)).toFixed(2)} m³
                </b>
              </span>
            </div>

            <button
              type="submit"
              className="w-full bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Khởi tạo ASN &amp; Khóa lịch cửa nhập
            </button>
            {asnMsg && <div className="text-xs text-[#7fae7a]">{asnMsg}</div>}
          </form>

          {/* Step 2 Receiving & Staging List */}
          <div className="lg:col-span-7 bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#ff7a29]">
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
                        ? 'border-[#ff7a29] bg-[#1c2127]'
                        : 'border-[#2d333b] bg-[#14171a]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-mono-tabular text-xs">
                        <span className="text-sm font-semibold text-[#e9e7e0]">{asn.asnCode}</span>
                        <span className="text-[#8b9098]"> · {asn.poCode} · </span>
                        <span className="text-[#ff7a29] font-medium">{asn.dock}</span>
                      </div>
                      <span className="text-xs font-mono-tabular text-[#4d8fb5]">
                        {asn.stage === 'scheduled' && 'Chờ xe cập bến'}
                        {asn.stage === 'staging' && 'Đang tại Staging Area (Chờ QC)'}
                        {asn.stage === 'qc_done' && 'Đã QC · Đang quét tem LPN'}
                        {asn.stage === 'putaway_ready' && 'Sẵn sàng Put-away lên kệ'}
                        {asn.stage === 'completed' && 'Đã cất kệ hoàn tất'}
                      </span>
                    </div>

                    <div className="text-xs text-[#c8ccd2]">
                      <b className="text-[#e9e7e0]">{asn.itemName}</b> — {asn.supplier}
                    </div>
                    <div className="text-xs font-mono-tabular text-[#8b9098] flex flex-wrap gap-4">
                      <span>
                        SL kế hoạch: <b className="text-[#e9e7e0]">{asn.expectedQty} {asn.unit}</b> ({asn.palletCount} pallet)
                      </span>
                      <span>KL: {totalW.toLocaleString('vi-VN')} kg</span>
                      <span>TT: {totalV.toFixed(2)} m³</span>
                      <span>Xe: {asn.truckPlate || '—'}</span>
                    </div>

                    {asn.stage === 'scheduled' && (
                      <div className="pt-2 border-t border-[#2a2f36] space-y-2.5">
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <span className="text-[#9aa0a8]">Kiểm tra ngoại quan:</span>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              checked={asn.outerCondition === 'ok'}
                              onChange={() => onUpdateAsn({ ...asn, outerCondition: 'ok' })}
                              className="accent-[#7fae7a]"
                            />
                            <span>Nguyên vẹn đạt chuẩn</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#e8b84b]">
                            <input
                              type="radio"
                              checked={asn.outerCondition === 'damaged'}
                              onChange={() => onUpdateAsn({ ...asn, outerCondition: 'damaged' })}
                              className="accent-[#e8b84b]"
                            />
                            <span>Có dấu hiệu hư hỏng / ẩm rách</span>
                          </label>
                        </div>

                        {asn.outerCondition === 'damaged' && (
                          <div className="bg-[#2a1f1a] border border-[#e8b84b]/40 p-3 space-y-2">
                            <input
                              type="text"
                              value={asn.anomalyNote}
                              onChange={(e) =>
                                onUpdateAsn({ ...asn, anomalyNote: e.target.value })
                              }
                              placeholder="Mô tả biên bản bất thường ngoại quan..."
                              className="w-full bg-[#171b1f] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-1.5 bg-[#20252b] border border-[#33383e] px-2.5 py-1 text-xs cursor-pointer">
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
                                  className="w-9 h-9 object-cover border border-[#33383e] cursor-pointer"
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
                          className="bg-[#4d8fb5] hover:bg-[#5ca1c9] text-[#111417] font-semibold px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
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
                          className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#ff7a29] px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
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
        <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2a2f36] pb-3">
            <h3 className="text-sm font-semibold text-[#ff7a29]">
              Bước 3 &amp; 4: Kiểm tra QC, Định danh Mã lô, In tem LPN &amp; Quét PDA thực nhập
            </h3>
            <select
              value={activeAsn?.id || ''}
              onChange={(e) => setActiveAsnId(e.target.value)}
              className="bg-[#20252b] border border-[#33383e] px-3 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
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
              <div className="lg:col-span-5 space-y-3 border border-[#2d333b] bg-[#14171a] p-4">
                <div className="text-xs font-semibold text-[#4d8fb5]">
                  Bước 3: Định danh Mã lô (Lot/Batch) &amp; Phân luồng QC
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] text-[#8b9098]">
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
                        className="text-[11px] text-[#ff7a29] hover:underline cursor-pointer"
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
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#8b9098] mb-1">Mã lô nhà cung cấp</label>
                    <input
                      type="text"
                      value={activeAsn.supplierLot}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, supplierLot: e.target.value })
                      }
                      placeholder="NCC-LOT..."
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">Ngày sản xuất (NSX)</label>
                    <input
                      type="date"
                      value={activeAsn.mfgDate}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, mfgDate: e.target.value })
                      }
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">Hạn sử dụng (HSD)</label>
                    <input
                      type="date"
                      value={activeAsn.expiryDate}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, expiryDate: e.target.value })
                      }
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">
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
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#7fae7a]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">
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
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e07a7a]"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#8b9098] mb-1">Nhân viên kiểm định QC</label>
                    <input
                      type="text"
                      value={activeAsn.qcInspector}
                      onChange={(e) =>
                        onUpdateAsn({ ...activeAsn, qcInspector: e.target.value })
                      }
                      className="w-full bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0]"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleGenerateLpnsAndConfirmQc(activeAsn)}
                  className="w-full bg-[#4d8fb5] hover:bg-[#5ca1c9] text-[#111417] font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <QrCode className="w-4 h-4" />
                  Phê duyệt QC &amp; In tem nhãn mã vạch LPN
                </button>
              </div>

              {/* Step 4: Printed LPN Labels & PDA Scan */}
              <div className="lg:col-span-7 space-y-4 border border-[#2d333b] bg-[#14171a] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#ff7a29]">
                    Bước 4: Tem LPN (License Plate Number) &amp; Quét PDA thực nhập
                  </div>
                  <span className="font-mono-tabular text-xs text-[#c8ccd2]">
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
                        className="flex-1 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                      />
                      <button
                        type="button"
                        onClick={() => handleScanLpn(activeAsn, pdaScanInput)}
                        className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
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
                                ? 'border-[#7fae7a] bg-[#19221b]'
                                : 'border-[#2d333b] bg-[#1a1f24]'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs font-mono-tabular">
                              <span className="font-bold text-[#e9e7e0]">{lpn}</span>
                              <span
                                className={
                                  isQuarantine ? 'text-[#e07a7a]' : 'text-[#7fae7a]'
                                }
                              >
                                {isQuarantine ? 'Quarantine' : 'Available'}
                              </span>
                            </div>
                            <BarcodeSvg value={lpn} />
                            <div className="text-[11px] font-mono-tabular text-[#8b9098]">
                              Lô: {activeAsn.lotNumber} · HSD: {fmtDate(activeAsn.expiryDate)}
                            </div>
                            <button
                              type="button"
                              disabled={isScanned}
                              onClick={() => handleScanLpn(activeAsn, lpn)}
                              className={`w-full py-1 text-[11px] font-medium cursor-pointer ${
                                isScanned
                                  ? 'bg-[#7fae7a]/20 text-[#7fae7a] cursor-default'
                                  : 'bg-[#252b33] hover:bg-[#ff7a29] hover:text-[#111417] text-[#e9e7e0]'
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
                      <div className="bg-[#2a2117] border border-[#e8b84b]/50 p-3 text-xs space-y-2">
                        <div className="flex items-center gap-2 text-[#e8b84b] font-medium">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>
                            Cảnh báo sai lệch thực nhập so với ASN ({activeAsn.expectedQty} {activeAsn.unit} /{' '}
                            {activeAsn.lpnList.length} LPN)
                          </span>
                        </div>
                        <label className="inline-flex items-center gap-2 text-[#e9e7e0] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeAsn.varianceConfirmed}
                            onChange={(e) =>
                              onUpdateAsn({
                                ...activeAsn,
                                varianceConfirmed: e.target.checked,
                              })
                            }
                            className="accent-[#e8b84b]"
                          />
                          <span>Quản lý kho xác nhận nguyên nhân &amp; phê duyệt chênh lệch</span>
                        </label>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={activeAsn.stage === 'putaway_ready' || activeAsn.stage === 'completed'}
                      onClick={() => handleFinalizeInboundReceipt(activeAsn)}
                      className="w-full bg-[#ff7a29] hover:bg-[#ff8f47] disabled:opacity-40 text-[#111417] font-semibold py-2 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <PackageCheck className="w-4 h-4" />
                      Chốt phiếu nhập kho &amp; Chuyển sang Put-away
                    </button>
                  </>
                ) : (
                  <div className="py-10 text-center text-xs text-[#8b9098]">
                    Hãy hoàn thành Bước 3 bên trái để sinh tem nhãn mã vạch LPN cho lô hàng.
                  </div>
                )}

                {pdaScanFeedback && (
                  <div
                    className={`text-xs ${
                      pdaScanFeedback.ok ? 'text-[#7fae7a]' : 'text-[#e8b84b]'
                    }`}
                  >
                    {pdaScanFeedback.text}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[#8b9098]">
              Chưa có phiếu ASN nào. Hãy tạo ở tab Bước 1-2.
            </div>
          )}
        </div>
      )}

      {/* ===================== SUB-TAB 3: PUT-AWAY 2-LAYER SCAN ===================== */}
      {subTab === 'putaway' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 bg-[#171b1f] border border-[#2d333b] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[#ff7a29]">
              Pallet chờ cất hàng lên kệ (Staging Area)
            </h3>
            {pendingPutAwayPallets.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#8b9098] border border-dashed border-[#2d333b]">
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
                        ? 'border-[#ff7a29] bg-[#20252b]'
                        : 'border-[#2d333b] bg-[#14171a]'
                    }`}
                  >
                    <div className="flex justify-between font-mono-tabular">
                      <span className="font-semibold text-[#ff7a29]">
                        {p.lpnCode || p.code}
                      </span>
                      <span className="text-[#8b9098]">{p.lotNumber}</span>
                    </div>
                    <div className="text-[#e9e7e0] font-medium">{p.name}</div>
                    <div className="text-[#8b9098] font-mono-tabular">
                      {p.qty} {p.unit} · Bảo quản: {p.storageType || 'normal'}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#ff7a29]">
              Bước 5: Chỉ dẫn vị trí tối ưu &amp; Quét PDA xác nhận 2 lớp
            </h3>
            {activePutAwayPallet && recommendedPutAwaySlot ? (
              <div className="space-y-4">
                <div className="bg-[#121518] border border-[#4d8fb5] p-4 space-y-2">
                  <div className="text-xs text-[#8b9098]">
                    Tọa độ đề xuất ({zoneMeta.ruleTitle} · Nhóm{' '}
                    <span className="text-[#ff7a29] font-semibold">{activePutAwayAbc}</span> · Không trộn lô):
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-4">
                    <span className="font-mono-tabular text-3xl font-bold text-[#ff7a29]">
                      {recommendedPutAwaySlot.label}
                    </span>
                    <span className="font-mono-tabular text-xs text-[#4d8fb5]">
                      LPN chỉ định: {activePutAwayPallet.lpnCode || activePutAwayPallet.code}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">
                      Lớp 1: Quét mã vạch trên Pallet (LPN)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={scanLpnInput}
                        onChange={(e) => setScanLpnInput(e.target.value)}
                        placeholder={activePutAwayPallet.lpnCode || activePutAwayPallet.code}
                        className="flex-1 bg-[#20252b] border border-[#33383e] px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setScanLpnInput(
                            activePutAwayPallet.lpnCode || activePutAwayPallet.code
                          )
                        }
                        className="bg-[#252b33] hover:bg-[#313842] border border-[#33383e] px-2.5 text-[11px] text-[#c8ccd2] cursor-pointer"
                      >
                        Quét mẫu
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#8b9098] mb-1">
                      Lớp 2: Quét mã vạch trên thanh kệ đích
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={scanSlotInput}
                        onChange={(e) => setScanSlotInput(e.target.value)}
                        placeholder={recommendedPutAwaySlot.label}
                        className="flex-1 bg-[#20252b] border border-[#33383e] px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
                      />
                      <button
                        type="button"
                        onClick={() => setScanSlotInput(recommendedPutAwaySlot.label)}
                        className="bg-[#252b33] hover:bg-[#313842] border border-[#33383e] px-2.5 text-[11px] text-[#c8ccd2] cursor-pointer"
                      >
                        Quét mẫu
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleVerifyTwoLayerPutAway}
                  className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-5 py-2.5 text-xs inline-flex items-center gap-2 cursor-pointer"
                >
                  <Truck className="w-4 h-4" />
                  Xác nhận 2 lớp &amp; Điều xe nâng 3D lên kệ
                </button>

                {putAwayFeedback && (
                  <div
                    className={`text-xs ${
                      putAwayFeedback.ok ? 'text-[#7fae7a]' : 'text-[#e8b84b]'
                    }`}
                  >
                    {putAwayFeedback.text}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-[#8b9098]">
                Chọn một pallet ở danh sách bên trái hoặc hoàn thành Bước 4 để thực hiện Put-away.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== SUB-TAB 4: CYCLE COUNT (BLIND COUNT) ===================== */}
      {subTab === 'cycle' && (
        <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#ff7a29]">
                Bước 7: Kiểm kê luân phiên định kỳ (Blind Count — Kiểm đếm mù)
              </h3>
              <p className="text-xs text-[#8b9098] mt-0.5">
                Nhân viên không nhìn thấy số tồn sổ sách trên PDA khi nhập số đếm thực tế.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={ccPalletId}
                onChange={(e) => setCcPalletId(e.target.value)}
                className="bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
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
                className="bg-[#20252b] border border-[#33383e] px-2.5 py-1.5 text-xs text-[#e9e7e0] w-36"
              />
              <button
                type="button"
                onClick={handleCreateCycleCount}
                className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                Tạo nhiệm vụ Cycle Count
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-[#2d333b]">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-[#1e2329] text-[#8b9098] border-b border-[#2d333b] text-left">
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
              <tbody className="divide-y divide-[#252a30]">
                {cycleCounts.map((cc) => {
                  const isPending = cc.status === 'pending';
                  const diff =
                    cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;
                  return (
                    <tr key={cc.id} className="hover:bg-[#ff7a29]/[0.04]">
                      <td className="py-2.5 px-3 font-mono-tabular text-[#ff7a29] font-semibold">
                        {cc.locationCode}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {cc.lpnCode} <span className="text-[#8b9098]">({cc.palletCode})</span>
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#c8ccd2]">
                        {cc.lotNumber}
                      </td>
                      <td className="py-2.5 px-3 text-[#e9e7e0]">{cc.itemName}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-right">
                        {isPending ? (
                          <span className="text-[#8b9098] inline-flex items-center gap-1">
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
                            className="w-20 bg-[#20252b] border border-[#33383e] px-2 py-1 text-right text-xs font-mono-tabular text-[#e9e7e0]"
                          />
                        ) : (
                          cc.countedQty
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {cc.status === 'pending' && (
                          <span className="text-[#8b9098]">Chờ đếm PDA</span>
                        )}
                        {cc.status === 'counted_match' && (
                          <span className="text-[#7fae7a]">Khớp sổ sách (0)</span>
                        )}
                        {cc.status === 'variance_pending' && (
                          <span className="text-[#e8b84b]">
                            Chênh lệch {diff! > 0 ? `+${diff}` : diff}
                          </span>
                        )}
                        {cc.status === 'approved' && (
                          <span className="text-[#4d8fb5]">Đã phê duyệt điều chỉnh</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {cc.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => handleSubmitBlindCount(cc)}
                            className="bg-[#4d8fb5] hover:bg-[#5ca1c9] text-[#111417] font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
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
                            className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-2.5 py-1 text-[11px] cursor-pointer"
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
          <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#ff7a29]">
                  Bước 8: Truy xuất nguồn gốc hai chiều tức thì
                </h3>
                <p className="text-xs text-[#8b9098] mt-0.5">
                  Nhập Mã lô (LOT), Mã LPN, Mã Pallet, ASN hoặc Biển số xe / Cont để truy ngược từ đơn xuất về QC đầu vào hoặc từ lô về tất cả đơn đã giao.
                </p>
              </div>
              <div className="flex gap-2 w-full sm:w-96">
                <input
                  type="text"
                  value={traceQuery}
                  onChange={(e) => setTraceQuery(e.target.value)}
                  placeholder="LOT-2612-DL01, LPN-..., PL-0001, 51F-..."
                  className="flex-1 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
                <span className="inline-flex items-center px-2.5 bg-[#20252b] border border-[#33383e] text-[#ff7a29]">
                  <Search className="w-4 h-4" />
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#4d8fb5]">
                  Chuỗi Lô hàng / Pallet khớp ({traceMatches.pallets.length})
                </div>
                {traceMatches.pallets.map((p) => {
                  const sIdx = slotAssignments.get(p.id);
                  const st = palletStatus(p);
                  const locStr =
                    !st.out && typeof sIdx === 'number' && layout.total > 0
                      ? (() => {
                          const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
                          return locLabel(row, col, lvl);
                        })()
                      : st.out
                      ? 'Đã xuất bến'
                      : 'Chưa lên kệ';
                  return (
                    <div
                      key={p.id}
                      className="border border-[#2d333b] bg-[#14171a] p-3.5 text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between font-mono-tabular">
                        <span className="font-semibold text-[#e9e7e0]">
                          {p.code} · {p.lpnCode || 'Chưa cấp LPN'}
                        </span>
                        <span className="text-[#ff7a29] font-semibold">{locStr}</span>
                      </div>
                      <div className="text-[#c8ccd2] font-medium">{p.name}</div>
                      <div className="font-mono-tabular text-[#8b9098]">
                        Lô: <b className="text-[#e9e7e0]">{p.lotNumber || '—'}</b> · NSX:{' '}
                        {fmtDate(p.mfgDate)} · HSD: {fmtDate(p.expiry)} · QC:{' '}
                        <b className="text-[#e9e7e0]">{p.qcInspector || '—'}</b>
                      </div>
                      {p.movementHistory && p.movementHistory.length > 0 && (
                        <div className="pt-2 border-t border-[#252a30] space-y-1">
                          {p.movementHistory.map((m) => (
                            <div
                              key={m.id}
                              className="text-[11px] font-mono-tabular text-[#9aa0a8]"
                            >
                              <span className="text-[#4d8fb5]">{m.time}</span> · {m.fromLoc} →{' '}
                              {m.toLoc} ({m.actor}) {m.note ? `— ${m.note}` : ''}
                            </div>
                          ))}
                        </div>
                      )}
                      {!st.out && (
                        <button
                          type="button"
                          onClick={() => onLocateIn3D(p.id)}
                          className="text-[11px] text-[#ff7a29] hover:underline cursor-pointer"
                        >
                          Mở định vị ô kệ trong Kho 3D →
                        </button>
                      )}
                    </div>
                  );
                })}
                {traceMatches.pallets.length === 0 && (
                  <div className="p-4 border border-dashed border-[#2d333b] text-xs text-[#8b9098]">
                    Không tìm thấy lô / pallet khớp.
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#ff7a29]">
                  Phiếu Xuất / Nhập liên quan ({traceMatches.ios.length})
                </div>
                {traceMatches.ios.map((r) => (
                  <div
                    key={r.id}
                    className="border border-[#2d333b] bg-[#14171a] p-3.5 text-xs space-y-1.5"
                  >
                    <div className="flex justify-between font-mono-tabular">
                      <span className="font-semibold text-[#ff7a29]">
                        {r.type === 'out' ? 'Xuất kho' : 'Nhập kho'} ({r.strategy || 'MANUAL'})
                      </span>
                      <span className="text-[#8b9098]">{r.time.replace('T', ' ')}</span>
                    </div>
                    <div className="font-mono-tabular text-[#e9e7e0]">
                      Xe: {r.truck || '—'} · Cont: {r.cont || '—'} · Người ký: {r.person}
                    </div>
                    <div className="font-mono-tabular text-[#8b9098]">
                      Lô / Pallet: {r.palletsInfo.map((pi) => `${pi.code}${pi.lotNumber ? ` (${pi.lotNumber})` : ''}`).join(', ')}
                    </div>
                    <div className="font-mono-tabular text-[#c8ccd2]">
                      Giá trị: {fmtVND(r.totalVal)}
                    </div>
                  </div>
                ))}
                {traceMatches.ios.length === 0 && (
                  <div className="p-4 border border-dashed border-[#2d333b] text-xs text-[#8b9098]">
                    Chưa có phiếu xuất/nhập liên quan từ khóa này.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* SOP-WMS-01 Coordination Reference */}
          <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#e9e7e0]">
              <BookOpen className="w-4 h-4 text-[#ff7a29]" />
              <span>Bảng tổng hợp phối hợp thao tác kho &amp; hệ thống WMS (SOP-WMS-01 v1.0)</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="border border-[#2d333b] bg-[#14171a] p-3.5 space-y-1">
                <div className="font-semibold text-[#ff7a29]">1. Cấu trúc mã lô chuẩn</div>
                <p className="font-mono-tabular text-[#e9e7e0]">PVC-261215-001</p>
                <p className="text-[#9aa0a8]">
                  Mã sản phẩm (PVC) + Ngày SX YYMMDD (261215) + Số thứ tự lô trong ngày (001).
                </p>
              </div>
              <div className="border border-[#2d333b] bg-[#14171a] p-3.5 space-y-1">
                <div className="font-semibold text-[#ff7a29]">2. Nguyên tắc 3 kho chuyên biệt</div>
                <p className="text-[#9aa0a8]">
                  <b className="text-[#e9e7e0]">Kho thường (FIFO):</b> từ cửa vào trong, tầng dưới trước.{' '}
                  <b className="text-[#e9e7e0]">Kho vật liệu (LIFO):</b> hàng mới xếp trên/trước.{' '}
                  <b className="text-[#e9e7e0]">Kho lạnh (FEFO):</b> HSD ngắn đặt phía trước.
                </p>
              </div>
              <div className="border border-[#2d333b] bg-[#14171a] p-3.5 space-y-1">
                <div className="font-semibold text-[#ff7a29]">3. Phân nhóm ABC (Quy luật 80/20)</div>
                <p className="text-[#9aa0a8]">
                  <b className="text-[#ff7a29]">Nhóm A</b> (10–20% SP, 70–80% giá trị): đặt gần cửa.{' '}
                  <b className="text-[#4d8fb5]">Nhóm B</b> (30% SP, 15–25% giá trị): vùng giữa.{' '}
                  <b className="text-[#e9e7e0]">Nhóm C</b> (50–60% SP, 5–10% giá trị): vùng xa/tầng cao.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#2d333b]">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#1e2329] text-[#8b9098] border-b border-[#2d333b] text-left">
                    <th className="py-2.5 px-3">Giai đoạn</th>
                    <th className="py-2.5 px-3">Thao tác thực tế tại kho</th>
                    <th className="py-2.5 px-3">Xử lý dữ liệu trên phần mềm WMS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252a30] text-[#c8ccd2]">
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">1. Chuẩn bị nhập</td>
                    <td className="py-2.5 px-3">Nhận chứng từ từ NCC, bố trí cửa nhập và vùng đệm.</td>
                    <td className="py-2.5 px-3">Tiếp nhận PO/ASN, tính thể tích, lập kế hoạch nhân sự và cửa nhập.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">2. Tiếp nhận &amp; QC</td>
                    <td className="py-2.5 px-3">Dỡ hàng xuống Staging Area, kiểm ngoại quan, lấy mẫu.</td>
                    <td className="py-2.5 px-3">Ghi nhận QC, cấp mã lô và phân loại Available / Quarantine.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">3. Định danh &amp; Nhập</td>
                    <td className="py-2.5 px-3">In và dán tem LPN lên pallet/thùng, dùng PDA quét từng kiện.</td>
                    <td className="py-2.5 px-3">Đối chiếu thực nhập với ASN theo thời gian thực, cảnh báo sai lệch.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">4. Lưu trữ (Put-away)</td>
                    <td className="py-2.5 px-3">Đưa hàng lên kệ bằng xe nâng, quét xác nhận 2 lớp (LPN + ô kệ).</td>
                    <td className="py-2.5 px-3">Đề xuất ô kệ tối ưu, khóa tọa độ lưu trữ và cộng tồn khả dụng.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">5. Giám sát &amp; Kiểm kê</td>
                    <td className="py-2.5 px-3">Chuyển kệ nội bộ, thực hiện đếm hàng định kỳ qua PDA.</td>
                    <td className="py-2.5 px-3">Hiển thị bản đồ kho, cảnh báo cận date, khóa lô hết hạn, kiểm kê mù.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-[#ff7a29]">6. Xuất &amp; Truy xuất</td>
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
