import React, { useEffect, useMemo, useState } from 'react';
import {
  AbcClass,
  PalletRecord,
  QcStatus,
  StorageType,
  UploadedFileItem,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  DOC_TYPES_CONFIG,
  WAREHOUSE_ZONES,
  computeAbcClassification,
  daysBetween,
  deriveProductGroup,
  fileToDataURLCompressed,
  fmtDate,
  fmtVND,
  generateStandardLotCode,
  locLabel,
  nextLotSequenceForDay,
  palletStatus,
  slotIndexToRCL,
  todayISO,
} from '../utils/warehouseMath';
import {
  Download,
  Edit3,
  Eye,
  MapPin,
  Paperclip,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';

interface PalletManagerTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  onAddPallets: (newPallets: PalletRecord[], animateInbound: boolean) => void;
  onUpdatePallet: (updated: PalletRecord) => void;
  onDeletePallet: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onOpenImage: (src: string) => void;
  onLocateIn3D: (id: string) => void;
}

export const PalletManagerTab: React.FC<PalletManagerTabProps> = ({
  zoneId,
  pallets,
  layout,
  slotAssignments,
  onAddPallets,
  onUpdatePallet,
  onDeletePallet,
  onOpenDetail,
  onOpenImage,
  onLocateIn3D,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [editId, setEditId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [productGroup, setProductGroup] = useState('');
  const [abcClass, setAbcClass] = useState<'' | AbcClass>('');
  const [lotNumber, setLotNumber] = useState('');
  const [lpnCode, setLpnCode] = useState('');
  const [mfgDate, setMfgDate] = useState(todayISO());
  const [qcStatus, setQcStatus] = useState<QcStatus>('available');
  const [storageType, setStorageType] = useState<StorageType>(zoneMeta.defaultStorageType);
  const [name, setName] = useState('');
  const [dateIn, setDateIn] = useState(todayISO());
  const [dateOut, setDateOut] = useState('');
  const [qty, setQty] = useState('100');
  const [palletCount, setPalletCount] = useState('1');
  const [unit, setUnit] = useState('thùng');
  const [price, setPrice] = useState('120000');
  const [unitWeight, setUnitWeight] = useState('1.3');
  const [expiry, setExpiry] = useState('');
  const [note, setNote] = useState('');

  const [receiverName, setReceiverName] = useState('');
  const [delivererName, setDelivererName] = useState('');
  const [truckPlate, setTruckPlate] = useState('');
  const [company, setCompany] = useState('');
  const [cccd, setCccd] = useState('');
  const [onlineConfirm, setOnlineConfirm] = useState('');
  const [docOther, setDocOther] = useState('');

  const [checkedDocs, setCheckedDocs] = useState<string[]>([]);
  const [docFiles, setDocFiles] = useState<Record<string, UploadedFileItem[]>>({});
  const [sealPhotos, setSealPhotos] = useState<UploadedFileItem[]>([]);
  const [animateInboundOnAdd, setAnimateInboundOnAdd] = useState(true);
  const [formMsg, setFormMsg] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<
    'all' | 'in' | 'out' | 'expiring' | 'expired' | 'quarantine' | 'locked'
  >('all');

  useEffect(() => {
    setEditId(null);
    setStorageType(WAREHOUSE_ZONES[zoneId].defaultStorageType);
    setFormMsg(null);
  }, [zoneId]);

  const generateNextCode = (): string => {
    let seq = pallets.length + 1;
    let candidate = '';
    do {
      candidate = 'PL-' + String(seq).padStart(4, '0');
      seq++;
    } while (pallets.some((p) => p.code === candidate || p.parentBatch === candidate));
    return candidate;
  };

  const handleAutoGenerateLot = () => {
    const grp = (productGroup.trim() || deriveProductGroup(name)).toUpperCase();
    const effMfg = mfgDate || dateIn || todayISO();
    const seq = nextLotSequenceForDay(pallets, grp, effMfg);
    if (!productGroup.trim()) setProductGroup(grp);
    setLotNumber(generateStandardLotCode(grp, effMfg, seq));
  };

  const resetForm = () => {
    setEditId(null);
    setCode('');
    setProductGroup('');
    setAbcClass('');
    setLotNumber('');
    setLpnCode('');
    setMfgDate(todayISO());
    setQcStatus('available');
    setStorageType(zoneMeta.defaultStorageType);
    setName('');
    setDateIn(todayISO());
    setDateOut('');
    setQty('100');
    setPalletCount('1');
    setUnit('thùng');
    setPrice('120000');
    setUnitWeight('1.3');
    setExpiry('');
    setNote('');
    setReceiverName('');
    setDelivererName('');
    setTruckPlate('');
    setCompany('');
    setCccd('');
    setOnlineConfirm('');
    setDocOther('');
    setCheckedDocs([]);
    setDocFiles({});
    setSealPhotos([]);
  };

  const handleToggleDoc = (docType: string) => {
    setCheckedDocs((prev) =>
      prev.includes(docType) ? prev.filter((x) => x !== docType) : [...prev, docType]
    );
  };

  const handleDocUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    docType: string
  ) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const loaded: UploadedFileItem[] = [];
    for (const f of files) {
      try {
        const dataUrl = await fileToDataURLCompressed(f);
        loaded.push({ name: f.name, dataUrl });
      } catch {
        // ignore individual file error
      }
    }
    setDocFiles((prev) => ({
      ...prev,
      [docType]: [...(prev[docType] || []), ...loaded],
    }));
    setCheckedDocs((prev) => (prev.includes(docType) ? prev : [...prev, docType]));
    e.target.value = '';
  };

  const handleSealUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const loaded: UploadedFileItem[] = [];
    for (const f of files) {
      try {
        const dataUrl = await fileToDataURLCompressed(f);
        loaded.push({ name: f.name, dataUrl });
      } catch {
        // ignore
      }
    }
    setSealPhotos((prev) => [...prev, ...loaded]);
    e.target.value = '';
  };

  const startEdit = (p: PalletRecord) => {
    setEditId(p.id);
    setCode(p.code);
    setProductGroup(p.productGroup || deriveProductGroup(p.name));
    setAbcClass(p.abcClass || '');
    setLotNumber(p.lotNumber || '');
    setLpnCode(p.lpnCode || '');
    setMfgDate(p.mfgDate || p.dateIn || todayISO());
    setQcStatus(p.qcStatus || 'available');
    setStorageType(p.storageType || zoneMeta.defaultStorageType);
    setName(p.name);
    setDateIn(p.dateIn || todayISO());
    setDateOut(p.dateOut || '');
    setQty(String(p.qty));
    setPalletCount('1');
    setUnit(p.unit || 'thùng');
    setPrice(String(p.price || 0));
    setUnitWeight(String(p.unitWeight || 0));
    setExpiry(p.expiry || '');
    setNote(p.note || '');
    setReceiverName(p.receiverName || '');
    setDelivererName(p.delivererName || '');
    setTruckPlate(p.truckPlate || '');
    setCompany(p.company || '');
    setCccd(p.cccd || '');
    setOnlineConfirm(p.onlineConfirm || '');
    setDocOther(p.docOther || '');
    setCheckedDocs(p.docTypes ? [...p.docTypes] : []);
    setDocFiles(p.docFiles ? JSON.parse(JSON.stringify(p.docFiles)) : {});
    setSealPhotos(p.sealPhotos ? [...p.sealPhotos] : []);
    setFormMsg(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormMsg({ text: 'Vui lòng nhập tên mặt hàng.', kind: 'err' });
      return;
    }
    if (!dateIn) {
      setFormMsg({ text: 'Vui lòng nhập ngày vào kho.', kind: 'err' });
      return;
    }

    const baseCode = code.trim() || generateNextCode();
    const effGroup = (productGroup.trim() || deriveProductGroup(trimmedName)).toUpperCase();
    const effMfg = mfgDate || dateIn || todayISO();
    const lotSeq = nextLotSequenceForDay(pallets, effGroup, effMfg);
    const effectiveLot = lotNumber.trim() || generateStandardLotCode(effGroup, effMfg, lotSeq);
    const baseLpn = lpnCode.trim() || `LPN-${baseCode.replace(/^PL-/, '')}`;
    const totalQty = parseFloat(qty) || 0;
    const count = Math.max(1, parseInt(palletCount, 10) || 1);
    const parsedPrice = parseFloat(price) || 0;
    const parsedUnitWeight = parseFloat(unitWeight) || 0;

    const handover = {
      receiverName: receiverName.trim(),
      delivererName: delivererName.trim(),
      truckPlate: truckPlate.trim(),
      company: company.trim(),
      cccd: cccd.trim(),
      onlineConfirm: onlineConfirm.trim(),
      docTypes: [...checkedDocs],
      docFiles: JSON.parse(JSON.stringify(docFiles)),
      docOther: docOther.trim(),
      sealPhotos: [...sealPhotos],
    };

    if (editId) {
      const existing = pallets.find((x) => x.id === editId);
      if (!existing) return;
      onUpdatePallet({
        ...existing,
        code: baseCode,
        productGroup: effGroup,
        abcClass: abcClass || undefined,
        lotNumber: effectiveLot,
        lpnCode: baseLpn,
        mfgDate: effMfg,
        qcStatus,
        storageType,
        name: trimmedName,
        dateIn,
        dateOut,
        qty: totalQty,
        unit: unit.trim() || 'thùng',
        price: parsedPrice,
        unitWeight: parsedUnitWeight,
        expiry,
        note: note.trim(),
        ...handover,
      });
      resetForm();
      setFormMsg({ text: `Đã cập nhật pallet ${baseCode}.`, kind: 'ok' });
      return;
    }

    const created: PalletRecord[] = [];
    if (count > 1) {
      const qtyPerPallet = Math.floor(totalQty / count);
      let remainder = totalQty % count;
      for (let i = 1; i <= count; i++) {
        const subCode = `${baseCode}-${i}`;
        if (pallets.some((x) => x.code === subCode)) {
          setFormMsg({ text: `Mã ${subCode} đã tồn tại trong kho.`, kind: 'err' });
          return;
        }
        const subQty = qtyPerPallet + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder--;
        created.push({
          id: `p_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          code: subCode,
          lpnCode: `${baseLpn}-${i}`,
          productGroup: effGroup,
          abcClass: abcClass || undefined,
          lotNumber: effectiveLot,
          mfgDate: effMfg,
          qcStatus,
          storageType,
          putAwayVerified: true,
          parentBatch: baseCode,
          batchIndex: `${i}/${count}`,
          name: trimmedName,
          dateIn,
          dateOut,
          qty: subQty,
          unit: unit.trim() || 'thùng',
          price: parsedPrice,
          unitWeight: parsedUnitWeight,
          expiry,
          note: `${note.trim() ? note.trim() + ' | ' : ''}Thuộc lô ${baseCode} (${i}/${count})`,
          ...handover,
        });
      }
    } else {
      if (pallets.some((x) => x.code === baseCode)) {
        setFormMsg({ text: `Mã pallet ${baseCode} đã tồn tại.`, kind: 'err' });
        return;
      }
      created.push({
        id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        code: baseCode,
        lpnCode: baseLpn,
        productGroup: effGroup,
        abcClass: abcClass || undefined,
        lotNumber: effectiveLot,
        mfgDate: effMfg,
        qcStatus,
        storageType,
        putAwayVerified: true,
        name: trimmedName,
        dateIn,
        dateOut,
        qty: totalQty,
        unit: unit.trim() || 'thùng',
        price: parsedPrice,
        unitWeight: parsedUnitWeight,
        expiry,
        note: note.trim(),
        ...handover,
      });
    }

    onAddPallets(created, animateInboundOnAdd && !dateOut);
    resetForm();
    setFormMsg({
      text:
        created.length > 1
          ? `Đã thêm ${created.length} pallet thuộc lô ${effectiveLot}.`
          : `Đã thêm pallet ${baseCode} (${effectiveLot}).`,
      kind: 'ok',
    });
  };

  const handleExportCSV = () => {
    if (!pallets.length) return;
    const headers = [
      'Mã pallet',
      'Mã LPN',
      'Mã lô (Lot)',
      'Nhóm ABC',
      'Trạng thái QC',
      'Lô gốc',
      'Mặt hàng',
      'Ngày vào',
      'Ngày ra',
      'Số lượng',
      'ĐVT',
      'Đơn giá',
      'Thành tiền',
      'Trọng lượng (kg)',
      'NSX',
      'Hạn SD',
    ];
    const rows = pallets.map((p) => [
      p.code,
      p.lpnCode || '',
      p.lotNumber || '',
      abcResult.classMap.get(p.id) || p.abcClass || '—',
      palletStatus(p).effectiveQc,
      p.parentBatch || '',
      p.name,
      p.dateIn,
      p.dateOut || '',
      p.qty,
      p.unit,
      p.price,
      (p.qty || 0) * (p.price || 0),
      (p.qty || 0) * (p.unitWeight || 0),
      p.mfgDate || '',
      p.expiry || '',
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `danh-sach-pallet-${zoneId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Summary KPIs
  let totalWeight = 0;
  let totalValue = 0;
  let totalIn = 0;
  let totalExpiring = 0;
  let totalExpired = 0;
  for (const p of pallets) {
    totalWeight += (p.qty || 0) * (p.unitWeight || 0);
    totalValue += (p.qty || 0) * (p.price || 0);
    const st = palletStatus(p);
    if (!st.out) totalIn++;
    if (st.expiryState === 'expiring') totalExpiring++;
    if (st.expiryState === 'expired') totalExpired++;
  }

  const filteredList = pallets
    .slice()
    .sort((a, b) => (b.dateIn || '').localeCompare(a.dateIn || ''))
    .filter((p) => {
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hit =
          p.code.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          (p.lotNumber && p.lotNumber.toLowerCase().includes(q)) ||
          (p.lpnCode && p.lpnCode.toLowerCase().includes(q)) ||
          (p.parentBatch && p.parentBatch.toLowerCase().includes(q));
        if (!hit) return false;
      }
      if (filterStatus !== 'all') {
        const st = palletStatus(p);
        if (filterStatus === 'in' && st.out) return false;
        if (filterStatus === 'out' && !st.out) return false;
        if (filterStatus === 'expiring' && st.expiryState !== 'expiring') return false;
        if (filterStatus === 'expired' && st.expiryState !== 'expired') return false;
        if (filterStatus === 'quarantine' && (st.out || st.effectiveQc !== 'quarantine')) return false;
        if (filterStatus === 'locked' && (st.out || st.effectiveQc !== 'locked')) return false;
      }
      return true;
    });

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#e9e7e0]">
          Quản lý Pallet &amp; Phân rã mã lô — {zoneMeta.label} ({zoneMeta.rule})
        </h2>
        <p className="text-xs text-[#8b9098] mt-1">
          Chuẩn mã lô: <span className="font-mono-tabular text-[#ff7a29]">NHÓM-YYMMDD-STT</span> (VD: PVC-261215-001) · Sắp xếp theo {zoneMeta.ruleTitle}.
        </p>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 border border-[#2d333b] bg-[#171b1f] divide-y sm:divide-y-0 sm:divide-x divide-[#2d333b]">
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Tổng số pallet</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#ff7a29] mt-1">
            {pallets.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Đang tồn kho</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#e9e7e0] mt-1">
            {totalIn}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Tổng trọng lượng</div>
          <div className="font-mono-tabular text-xl font-semibold text-[#e9e7e0] mt-1">
            {totalWeight.toLocaleString('vi-VN')} kg
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Tổng giá trị</div>
          <div className="font-mono-tabular text-xl font-semibold text-[#e9e7e0] mt-1">
            {fmtVND(totalValue)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Sắp hết / Hết hạn</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              totalExpiring + totalExpired > 0 ? 'text-[#e8b84b]' : 'text-[#7fae7a]'
            }`}
          >
            {totalExpiring} / {totalExpired}
          </div>
        </div>
      </div>

      {/* Create / Edit Form */}
      <form onSubmit={handleSubmit} className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-[#ff7a29]">
            {editId ? `Chỉnh sửa Pallet (${code})` : 'Thêm / Nhập Pallet Mới'}
          </h3>
          {!editId && (
            <label className="inline-flex items-center gap-2 text-xs text-[#c8ccd2] cursor-pointer">
              <input
                type="checkbox"
                checked={animateInboundOnAdd}
                onChange={(e) => setAnimateInboundOnAdd(e.target.checked)}
                className="accent-[#ff7a29]"
              />
              <span>Tự động chạy xe nâng nhập kho 3D khi xem sơ đồ</span>
            </label>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Mã pallet gốc</label>
            <div className="flex gap-1">
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="VD: PL-0005"
                className="flex-1 min-w-0 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
              />
              <button
                type="button"
                onClick={() => setCode(generateNextCode())}
                className="bg-[#262b32] hover:bg-[#313740] border border-[#33383e] text-xs px-2.5 text-[#c8ccd2] whitespace-nowrap cursor-pointer"
              >
                Tự sinh
              </button>
            </div>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] text-[#8b9098] mb-1">Tên mặt hàng</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="VD: Mì tôm Hảo Hảo"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Ngày vào kho</label>
            <input
              type="date"
              value={dateIn}
              onChange={(e) => setDateIn(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Ngày ra kho</label>
            <input
              type="date"
              value={dateOut}
              onChange={(e) => setDateOut(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Tổng SL (Thùng/Kiện)</label>
            <input
              type="number"
              min={1}
              step={1}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          {!editId && (
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Số pallet chia lô</label>
              <input
                type="number"
                min={1}
                step={1}
                value={palletCount}
                onChange={(e) => setPalletCount(e.target.value)}
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Đơn vị tính</label>
            <input
              type="text"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Đơn giá / 1 ĐVT (đ)</label>
            <input
              type="number"
              min={0}
              step={1000}
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Khối lượng / 1 ĐVT (kg)</label>
            <input
              type="number"
              min={0}
              step={0.1}
              value={unitWeight}
              onChange={(e) => setUnitWeight(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Ngày sản xuất (NSX)</label>
            <input
              type="date"
              value={mfgDate}
              onChange={(e) => setMfgDate(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Hạn sử dụng (HSD)</label>
            <input
              type="date"
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Nhóm SP (Mã lô)</label>
            <input
              type="text"
              value={productGroup}
              onChange={(e) => setProductGroup(e.target.value.toUpperCase())}
              placeholder="VD: PVC"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] text-[#8b9098] mb-1">
              Mã lô chuẩn (Mã SP + YYMMDD + STT)
            </label>
            <div className="flex gap-1">
              <input
                type="text"
                value={lotNumber}
                onChange={(e) => setLotNumber(e.target.value.toUpperCase())}
                placeholder="VD: PVC-261215-001"
                className="flex-1 min-w-0 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
              />
              <button
                type="button"
                onClick={handleAutoGenerateLot}
                className="bg-[#262b32] hover:bg-[#313740] border border-[#33383e] text-xs px-2.5 text-[#ff7a29] whitespace-nowrap cursor-pointer"
                title="Tạo mã lô theo chuẩn Mã SP + YYMMDD + STT"
              >
                Sinh mã lô
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Phân nhóm ABC</label>
            <select
              value={abcClass}
              onChange={(e) => setAbcClass(e.target.value as '' | AbcClass)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            >
              <option value="">Tự động (Quy luật 80/20)</option>
              <option value="A">Nhóm A (70-80% giá trị · Gần cửa)</option>
              <option value="B">Nhóm B (15-25% giá trị · Vùng giữa)</option>
              <option value="C">Nhóm C (5-10% giá trị · Xa/Tầng cao)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Mã LPN (Tem kiện)</label>
            <input
              type="text"
              value={lpnCode}
              onChange={(e) => setLpnCode(e.target.value)}
              placeholder="Tự sinh nếu để trống"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Trạng thái QC</label>
            <select
              value={qcStatus}
              onChange={(e) => setQcStatus(e.target.value as QcStatus)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            >
              <option value="available">Available (Đạt chuẩn)</option>
              <option value="quarantine">Quarantine (Biệt trữ QC)</option>
              <option value="locked">Locked (Khóa xuất)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Điều kiện bảo quản</label>
            <select
              value={storageType}
              onChange={(e) => setStorageType(e.target.value as StorageType)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            >
              <option value="normal">Thường (Kho khô)</option>
              <option value="cold">Kho lạnh / Mát</option>
              <option value="fragile">Hàng dễ vỡ (Ưu tiên tầng 1)</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] text-[#8b9098] mb-1">Ghi chú</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ghi chú tùy chọn"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            />
          </div>
        </div>

        {/* Giao nhận & Giấy tờ */}
        <div className="pt-4 border-t border-[#2a2f36] space-y-4">
          <div className="text-xs font-semibold text-[#ff7a29]">
            Thông tin giao nhận &amp; Giấy tờ đính kèm
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Người nhận</label>
              <input
                type="text"
                value={receiverName}
                onChange={(e) => setReceiverName(e.target.value)}
                placeholder="Họ và tên"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Người giao</label>
              <input
                type="text"
                value={delivererName}
                onChange={(e) => setDelivererName(e.target.value)}
                placeholder="Họ và tên"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Biển số xe</label>
              <input
                type="text"
                value={truckPlate}
                onChange={(e) => setTruckPlate(e.target.value)}
                placeholder="VD: 51C-123.45"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Công ty giao hàng</label>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Đơn vị vận chuyển"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Số CCCD</label>
              <input
                type="text"
                value={cccd}
                onChange={(e) => setCccd(e.target.value)}
                placeholder="12 số"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Giấy xác nhận online</label>
              <input
                type="text"
                value={onlineConfirm}
                onChange={(e) => setOnlineConfirm(e.target.value)}
                placeholder="Mã / Link xác nhận"
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
              />
            </div>
          </div>

          {/* Chứng từ đính kèm từng loại */}
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-2">
              Giấy tờ kèm theo &amp; Đính kèm tệp riêng từng loại
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {DOC_TYPES_CONFIG.map((docType) => {
                const files = docFiles[docType] || [];
                const isChecked = checkedDocs.includes(docType) || files.length > 0;
                return (
                  <div
                    key={docType}
                    className={`border p-2.5 space-y-2 transition-colors ${
                      isChecked
                        ? 'border-[#ff7a29] bg-[#1e2328]'
                        : 'border-[#2d333b] bg-[#14171a]'
                    }`}
                  >
                    <label className="flex items-center gap-2 text-xs text-[#e9e7e0] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => handleToggleDoc(docType)}
                        className="accent-[#ff7a29]"
                      />
                      <span className="truncate font-medium">{docType}</span>
                    </label>
                    <label className="flex items-center justify-center gap-1.5 text-[11px] text-[#9aa0a8] hover:text-[#ff7a29] border border-dashed border-[#33383e] hover:border-[#ff7a29] py-1 px-2 cursor-pointer">
                      <Paperclip className="w-3 h-3" />
                      <span>Đính kèm tệp</span>
                      <input
                        type="file"
                        multiple
                        accept="image/*,.pdf,.doc,.docx"
                        onChange={(e) => handleDocUpload(e, docType)}
                        className="hidden"
                      />
                    </label>
                    {files.length > 0 && (
                      <div className="text-[10px] font-mono-tabular text-[#ff7a29]">
                        Đã đính kèm: {files.length} tệp
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">Giấy tờ khác</label>
              <input
                type="text"
                value={docOther}
                onChange={(e) => setDocOther(e.target.value)}
                placeholder="VD: Giấy ủy quyền nhận hàng..."
                className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
              />
            </div>

            <div>
              <label className="block text-[11px] text-[#8b9098] mb-1">
                Hình ảnh seal / chụp nguyên trạng pallet
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] px-3 py-1.5 text-xs text-[#c8ccd2] cursor-pointer">
                  <Plus className="w-3.5 h-3.5 text-[#ff7a29]" />
                  <span>Chọn ảnh</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleSealUpload}
                    className="hidden"
                  />
                </label>

                {sealPhotos.map((ph, idx) => (
                  <div key={idx} className="relative inline-block">
                    <img
                      src={ph.dataUrl}
                      alt={ph.name}
                      referrerPolicy="no-referrer"
                      onClick={() => onOpenImage(ph.dataUrl)}
                      className="w-11 h-11 object-cover border border-[#33383e] cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSealPhotos((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#c94f4f] text-white flex items-center justify-center text-[10px] cursor-pointer"
                      aria-label="Xóa ảnh"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="submit"
            className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-5 py-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {editId ? 'Lưu cập nhật Pallet' : 'Thêm Pallet (Tự sinh mã con nếu chia lô)'}
          </button>
          <button
            type="button"
            onClick={resetForm}
            className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#c8ccd2] px-4 py-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Làm mới form
          </button>
          {formMsg && (
            <span
              className={`text-xs ${
                formMsg.kind === 'ok' ? 'text-[#7fae7a]' : 'text-[#e8b84b]'
              }`}
            >
              {formMsg.text}
            </span>
          )}
          <button
            type="button"
            onClick={handleExportCSV}
            className="ml-auto bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#c8ccd2] px-4 py-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Xuất CSV
          </button>
        </div>
      </form>

      {/* Pallet Table */}
      <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#ff7a29]">Danh sách Pallet</h3>
          <div className="flex flex-wrap items-center gap-2.5 flex-1 max-w-2xl justify-end">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm theo mã pallet, mã LPN, mã lô hoặc tên mặt hàng..."
              className="flex-1 min-w-[200px] bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as typeof filterStatus)}
              className="bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs text-[#e9e7e0]"
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="in">Đang tồn kho</option>
              <option value="out">Đã xuất kho</option>
              <option value="expiring">Cận hạn (≤60 ngày)</option>
              <option value="expired">Đã hết hạn</option>
              <option value="quarantine">Biệt trữ (Quarantine)</option>
              <option value="locked">Khóa xuất (Locked)</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#2d333b]">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-[#1e2329] text-[#8b9098] border-b border-[#2d333b] text-left">
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Mã pallet / LPN</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Mã lô (Lot)</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">ABC</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Vị trí 3D</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Mặt hàng</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Ngày vào</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">SL</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Thành tiền</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Hạn SD</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Tồn kho</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Trọng lượng</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Trạng thái QC</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#252a30]">
              {filteredList.map((p) => {
                const weight = (p.qty || 0) * (p.unitWeight || 0);
                const amount = (p.qty || 0) * (p.price || 0);
                const days = daysBetween(p.dateIn, p.dateOut || null);
                const st = palletStatus(p);
                const sIdx = slotAssignments.get(p.id);
                const locStr =
                  !st.out && typeof sIdx === 'number' && layout.total > 0
                    ? (() => {
                        const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
                        return locLabel(row, col, lvl);
                      })()
                    : '—';
                const pAbc = abcResult.classMap.get(p.id) || p.abcClass;

                const statusParts: string[] = [st.out ? 'Đã xuất' : 'Đang tồn'];
                if (!st.out) {
                  if (st.effectiveQc === 'locked') statusParts.push('Khóa hết hạn');
                  else if (st.effectiveQc === 'quarantine') statusParts.push('Biệt trữ QC');
                  else if (st.expiryState === 'expiring') statusParts.push('Cận hạn');
                  else statusParts.push('Đạt chuẩn');
                }

                return (
                  <tr key={p.id} className="hover:bg-[#ff7a29]/[0.04]">
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      <div className="font-semibold text-[#e9e7e0]">
                        {p.code}
                        {p.batchIndex && (
                          <span className="text-[#ff7a29] ml-1.5">({p.batchIndex})</span>
                        )}
                      </div>
                      {p.lpnCode && (
                        <div className="text-[10px] text-[#8b9098]">{p.lpnCode}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap text-[#c8ccd2]">
                      {p.lotNumber || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap font-semibold">
                      {pAbc ? (
                        <span
                          className={
                            pAbc === 'A'
                              ? 'text-[#ff7a29]'
                              : pAbc === 'B'
                              ? 'text-[#4d8fb5]'
                              : 'text-[#8b9098]'
                          }
                        >
                          Nhóm {pAbc}
                        </span>
                      ) : (
                        <span className="text-[#6c737c]">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap text-[#ff7a29] font-medium">
                      {locStr}
                    </td>
                    <td className="py-2.5 px-3 text-[#e9e7e0] min-w-[170px]">{p.name}</td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap text-[#9aa0a8]">
                      {fmtDate(p.dateIn)}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {p.qty} {p.unit}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#e9e7e0]">
                      {fmtVND(amount)}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap text-[#9aa0a8]">
                      {p.expiry ? fmtDate(p.expiry) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap text-[#9aa0a8]">
                      {days === null ? '—' : `${days} ngày`}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {weight.toLocaleString('vi-VN')} kg
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={
                          st.out
                            ? 'text-[#8b9098]'
                            : st.effectiveQc === 'locked'
                            ? 'text-[#e07a7a]'
                            : st.effectiveQc === 'quarantine'
                            ? 'text-[#ff7a29]'
                            : st.expiryState === 'expiring'
                            ? 'text-[#e8b84b]'
                            : 'text-[#7fae7a]'
                        }
                      >
                        {statusParts.join(' · ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        {!st.out && (
                          <button
                            type="button"
                            onClick={() => onLocateIn3D(p.id)}
                            className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#ff7a29] px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            title="Xem & Di chuyển trong kho 3D"
                          >
                            <MapPin className="w-3 h-3" />
                            3D
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenDetail(p.id)}
                          className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          Chi tiết
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(p)}
                          className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-[#c8ccd2] px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          Sửa
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePallet(p.id)}
                          className="bg-[#c94f4f]/15 hover:bg-[#c94f4f] border border-[#c94f4f]/40 text-[#e07a7a] hover:text-white px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          Xóa
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filteredList.length === 0 && (
            <div className="p-8 text-center text-xs text-[#8b9098]">
              Không có pallet nào phù hợp bộ lọc.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
