import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  IoRecord,
  PalletRecord,
  UploadedFileItem,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  WAREHOUSE_ZONES,
  computeAbcClassification,
  fileToDataURLCompressed,
  fmtDate,
  fmtVND,
  nowLocalISO,
  palletStatus,
  suggestFefoFifoAllocation,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Eraser,
  Lock,
  Plus,
  RotateCcw,
  ScanBarcode,
  ShieldAlert,
  Square,
  Trash2,
  Truck,
} from 'lucide-react';

interface IoSignatureTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  ioRecords: IoRecord[];
  onCreateIoRecord: (record: IoRecord, selectedPalletIds: string[], animate3D: boolean) => void;
  onDeleteIoRecord: (id: string) => void;
  onOpenImage: (src: string) => void;
}

const CONTAINER_TYPES = [
  { value: "Container 20' Dry", label: "Container 20' Thường (GP)" },
  { value: "Container 40' Dry", label: "Container 40' Thường (GP)" },
  { value: "Container 40' HC", label: "Container 40' Cao (HQ/HC)" },
  { value: "Container 45' HC", label: "Container 45' Cao (HQ)" },
  { value: 'Container Lạnh (Reefer)', label: 'Container Lạnh (RF)' },
  { value: 'Container Flat Rack', label: 'Container Flat Rack / Open Top' },
  { value: 'Xe tải thùng 5 tấn', label: 'Xe tải 5 tấn' },
  { value: 'Xe tải thùng 15 tấn', label: 'Xe tải 15 tấn' },
  { value: 'Xe tải đầu kéo / Fooc', label: 'Xe đầu kéo rơ-moóc' },
  { value: 'Khác', label: 'Phương tiện khác' },
];

export const IoSignatureTab: React.FC<IoSignatureTabProps> = ({
  zoneId,
  pallets,
  ioRecords,
  onCreateIoRecord,
  onDeleteIoRecord,
  onOpenImage,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const [ioType, setIoType] = useState<'in' | 'out'>('out');
  const [strategy, setStrategy] = useState<'FEFO' | 'FIFO' | 'LIFO' | 'MANUAL'>(zoneMeta.rule);
  const [contType, setContType] = useState(
    zoneId === 'cold' ? 'Container Lạnh (Reefer)' : CONTAINER_TYPES[0].value
  );
  const [truck, setTruck] = useState('');
  const [cont, setCont] = useState('');
  const [seal, setSeal] = useState('');
  const [person, setPerson] = useState('');
  const [cccd, setCccd] = useState('');
  const [time, setTime] = useState(nowLocalISO());
  const [note, setNote] = useState('');

  const [palletSearch, setPalletSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pdaScanInput, setPdaScanInput] = useState('');
  const [pdaVerifiedIds, setPdaVerifiedIds] = useState<string[]>([]);
  const [pdaAlert, setPdaAlert] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);
  const [photos, setPhotos] = useState<UploadedFileItem[]>([]);
  const [animateOutbound3D, setAnimateOutbound3D] = useState(true);
  const [formMsg, setFormMsg] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'in' | 'out'>('all');

  // Signature Canvas Refs
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const sigHasDrawnRef = useRef(false);

  useEffect(() => {
    const cvs = sigCanvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const getXY = (e: MouseEvent | TouchEvent) => {
      const rect = cvs.getBoundingClientRect();
      const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
      const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
      return {
        x: ((clientX - rect.left) / rect.width) * cvs.width,
        y: ((clientY - rect.top) / rect.height) * cvs.height,
      };
    };

    const start = (e: MouseEvent | TouchEvent) => {
      if ('touches' in e) e.preventDefault();
      isDrawingRef.current = true;
      sigHasDrawnRef.current = true;
      const { x, y } = getXY(e);
      ctx.beginPath();
      ctx.moveTo(x, y);
    };

    const move = (e: MouseEvent | TouchEvent) => {
      if (!isDrawingRef.current) return;
      if ('touches' in e) e.preventDefault();
      const { x, y } = getXY(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    };

    const end = () => {
      isDrawingRef.current = false;
    };

    cvs.addEventListener('mousedown', start);
    cvs.addEventListener('mousemove', move);
    window.addEventListener('mouseup', end);
    cvs.addEventListener('touchstart', start, { passive: false });
    cvs.addEventListener('touchmove', move, { passive: false });
    cvs.addEventListener('touchend', end);

    return () => {
      cvs.removeEventListener('mousedown', start);
      cvs.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', end);
      cvs.removeEventListener('touchstart', start);
      cvs.removeEventListener('touchmove', move);
      cvs.removeEventListener('touchend', end);
    };
  }, []);

  const clearSignature = () => {
    const cvs = sigCanvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    sigHasDrawnRef.current = false;
  };

  const resetForm = () => {
    setTruck('');
    setCont('');
    setSeal('');
    setPerson('');
    setCccd('');
    setTime(nowLocalISO());
    setNote('');
    setSelectedIds([]);
    setPdaScanInput('');
    setPdaVerifiedIds([]);
    setPdaAlert(null);
    setPhotos([]);
    clearSignature();
  };

  useEffect(() => {
    setStrategy(WAREHOUSE_ZONES[zoneId].rule);
    setContType(zoneId === 'cold' ? 'Container Lạnh (Reefer)' : CONTAINER_TYPES[0].value);
    setSelectedIds([]);
    setPdaVerifiedIds([]);
    setPdaAlert(null);
    setFormMsg(null);
  }, [zoneId]);

  const inStockPallets = pallets.filter((p) => !palletStatus(p).out);
  const visiblePalletChoices = inStockPallets
    .filter((p) => {
      if (!palletSearch.trim()) return true;
      const q = palletSearch.trim().toLowerCase();
      return (
        p.code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.lotNumber || '').toLowerCase().includes(q) ||
        (p.lpnCode || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (ioType === 'out' && strategy === 'FEFO') {
        return (a.expiry || '9999-12-31').localeCompare(b.expiry || '9999-12-31');
      }
      if (ioType === 'out' && strategy === 'LIFO') {
        return (b.mfgDate || b.dateIn || '').localeCompare(a.mfgDate || a.dateIn || '');
      }
      return (a.dateIn || a.mfgDate || '').localeCompare(b.dateIn || b.mfgDate || '');
    });

  const isBlockedForOutbound = (p: PalletRecord): string | null => {
    if (ioType !== 'out') return null;
    const st = palletStatus(p);
    if (st.expiryState === 'expired' || st.effectiveQc === 'locked') {
      return 'Khóa hết hạn (SOP-06)';
    }
    if (st.effectiveQc === 'quarantine') {
      return 'Đang biệt trữ QC';
    }
    return null;
  };

  const toggleSelectPallet = (p: PalletRecord) => {
    const blockReason = isBlockedForOutbound(p);
    if (blockReason) {
      setFormMsg({
        text: `Không thể xuất pallet ${p.code}: ${blockReason}.`,
        kind: 'err',
      });
      return;
    }
    setStrategy((prev) => (prev === 'MANUAL' ? 'MANUAL' : prev));
    setSelectedIds((prev) => {
      const exists = prev.includes(p.id);
      if (exists) {
        setPdaVerifiedIds((v) => v.filter((x) => x !== p.id));
        return prev.filter((x) => x !== p.id);
      }
      return [...prev, p.id];
    });
  };

  const handleApplyStrategy = (nextStrategy: 'FEFO' | 'FIFO' | 'LIFO') => {
    setStrategy(nextStrategy);
    const ordered = suggestFefoFifoAllocation(pallets, nextStrategy, palletSearch);
    if (ordered.length === 0) {
      setFormMsg({
        text: 'Không có pallet đạt chuẩn (Available & còn hạn) để phân bổ.',
        kind: 'err',
      });
      return;
    }
    const pick = ordered.slice(0, Math.min(2, ordered.length));
    setSelectedIds(pick.map((p) => p.id));
    setPdaVerifiedIds([]);
    setPdaAlert(null);
    setFormMsg({
      text: `Đã phân bổ ${pick.length} pallet theo nguyên tắc ${nextStrategy} (${pick
        .map((p) =>
          nextStrategy === 'FEFO'
            ? `${p.code} · HSD ${fmtDate(p.expiry)}`
            : `${p.code} · Nhập ${fmtDate(p.dateIn)}`
        )
        .join(', ')}).`,
      kind: 'ok',
    });
  };

  const handlePdaVerifyScan = (rawCode?: string) => {
    const code = (rawCode ?? pdaScanInput).trim().toLowerCase();
    if (!code) return;
    const hitInAll = pallets.find(
      (p) =>
        p.code.toLowerCase() === code ||
        (p.lpnCode || '').toLowerCase() === code ||
        (p.lotNumber || '').toLowerCase() === code
    );
    if (!hitInAll) {
      setPdaAlert({
        text: `CẢNH BÁO PDA: Không tìm thấy mã ${rawCode ?? pdaScanInput} trong hệ thống!`,
        kind: 'err',
      });
      return;
    }
    const block = isBlockedForOutbound(hitInAll);
    if (block) {
      setPdaAlert({
        text: `CHẶN XUẤT KHO: Pallet ${hitInAll.code} (${hitInAll.lotNumber || '—'}) thuộc diện ${block}!`,
        kind: 'err',
      });
      return;
    }
    if (!selectedIds.includes(hitInAll.id)) {
      setPdaAlert({
        text: `CẢNH BÁO NHẦM LÔ: Mã vừa quét (${hitInAll.code} · ${hitInAll.lotNumber || '—'}) KHÔNG nằm trong danh sách lấy hàng ${strategy} đã chỉ định!`,
        kind: 'err',
      });
      return;
    }
    setPdaVerifiedIds((prev) => (prev.includes(hitInAll.id) ? prev : [...prev, hitInAll.id]));
    setPdaScanInput('');
    setPdaAlert({
      text: `PDA Xác nhận đúng lô: ${hitInAll.code} · ${hitInAll.lpnCode || 'LPN'} · ${hitInAll.lotNumber || '—'}`,
      kind: 'ok',
    });
  };

  const selectedPallets = pallets.filter((p) => selectedIds.includes(p.id));
  const calcQty = selectedPallets.reduce((s, p) => s + (p.qty || 0), 0);
  const calcWgt = selectedPallets.reduce(
    (s, p) => s + (p.qty || 0) * (p.unitWeight || 0),
    0
  );
  const calcVal = selectedPallets.reduce(
    (s, p) => s + (p.qty || 0) * (p.price || 0),
    0
  );

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
    setPhotos((prev) => [...prev, ...loaded]);
    e.target.value = '';
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!truck.trim() && !cont.trim() && !seal.trim()) {
      setFormMsg({ text: 'Vui lòng nhập số xe, container hoặc số seal.', kind: 'err' });
      return;
    }
    if (!person.trim()) {
      setFormMsg({ text: 'Vui lòng nhập tên người giao / nhận.', kind: 'err' });
      return;
    }
    if (ioType === 'out' && selectedPallets.length > 0) {
      const blocked = selectedPallets.find((p) => isBlockedForOutbound(p) !== null);
      if (blocked) {
        setFormMsg({
          text: `Không thể xuất pallet ${blocked.code}: ${isBlockedForOutbound(blocked)}.`,
          kind: 'err',
        });
        return;
      }
      const unverified = selectedPallets.filter((p) => !pdaVerifiedIds.includes(p.id));
      if (unverified.length > 0) {
        setFormMsg({
          text: `Vui lòng quét PDA xác nhận chống nhầm lô cho ${unverified.length} pallet trước khi xuất (${unverified.map((u) => u.code).join(', ')}).`,
          kind: 'err',
        });
        return;
      }
    }

    const signature =
      sigHasDrawnRef.current && sigCanvasRef.current
        ? sigCanvasRef.current.toDataURL('image/png')
        : null;

    const record: IoRecord = {
      id: `io_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: ioType,
      strategy: ioType === 'out' ? strategy : undefined,
      contType,
      truck: truck.trim(),
      cont: cont.trim(),
      seal: seal.trim(),
      person: person.trim(),
      cccd: cccd.trim(),
      time,
      note: note.trim(),
      palletsInfo: selectedPallets.map((p) => ({
        code: p.code,
        name: p.name,
        qty: p.qty,
        unit: p.unit,
        lotNumber: p.lotNumber,
        lpnCode: p.lpnCode,
        expiry: p.expiry,
        abcClass: abcResult.classMap.get(p.id) || p.abcClass,
      })),
      totalPallets: selectedPallets.length,
      totalVal: calcVal,
      totalWgt: calcWgt,
      signature,
      photos: [...photos],
    };

    onCreateIoRecord(record, selectedIds, ioType === 'out' && animateOutbound3D);
    resetForm();
    setFormMsg({
      text:
        ioType === 'out'
          ? `Đã lưu phiếu xuất kho ${strategy} (${zoneMeta.label}) và cập nhật trạng thái pallet.`
          : `Đã lưu phiếu nhập kho (${zoneMeta.label}).`,
      kind: 'ok',
    });
  };

  const totalIn = ioRecords.filter((r) => r.type === 'in').length;
  const totalOut = ioRecords.filter((r) => r.type === 'out').length;
  const totalSigs = ioRecords.filter((r) => r.signature).length;

  const filteredRecords = ioRecords
    .slice()
    .sort((a, b) => (b.time || '').localeCompare(a.time || ''))
    .filter((r) => {
      if (historyFilter !== 'all' && r.type !== historyFilter) return false;
      if (historySearch.trim()) {
        const q = historySearch.trim().toLowerCase();
        const hit =
          r.truck.toLowerCase().includes(q) ||
          r.cont.toLowerCase().includes(q) ||
          r.seal.toLowerCase().includes(q) ||
          r.person.toLowerCase().includes(q) ||
          r.palletsInfo.some((p) => p.code.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#e9e7e0]">
          Nhập / Xuất kho &amp; Ký nhận điện tử — {zoneMeta.label} ({zoneMeta.rule})
        </h2>
        <p className="text-xs text-[#8b9098] mt-1">
          Chiến lược mặc định của khu kho này: <b className="text-[#ff7a29]">{zoneMeta.ruleTitle}</b>. Quét PDA xác nhận đúng lô trước khi xuất bến.
        </p>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 border border-[#2d333b] bg-[#171b1f] divide-y sm:divide-y-0 sm:divide-x divide-[#2d333b]">
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Tổng số phiếu</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#e9e7e0] mt-1">
            {ioRecords.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Phiếu Nhập kho</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#4d8fb5] mt-1">
            {totalIn}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Phiếu Xuất kho</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#ff7a29] mt-1">
            {totalOut}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8b9098]">Đã ký xác nhận</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#7fae7a] mt-1">
            {totalSigs}
          </div>
        </div>
      </div>

      {/* Create Slip Form */}
      <form onSubmit={handleSubmit} className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#ff7a29]">
            Tạo phiếu nhập / xuất kho &amp; Ký nhận online
          </h3>
          {ioType === 'out' && (
            <label className="inline-flex items-center gap-2 text-xs text-[#c8ccd2] cursor-pointer">
              <input
                type="checkbox"
                checked={animateOutbound3D}
                onChange={(e) => setAnimateOutbound3D(e.target.checked)}
                className="accent-[#ff7a29]"
              />
              <span>Chạy mô phỏng xe nâng xuất pallet ra bãi 3D</span>
            </label>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setIoType('in')}
            className={`py-2.5 px-4 border text-xs font-medium text-left cursor-pointer transition-colors ${
              ioType === 'in'
                ? 'border-[#4d8fb5] bg-[#20262d] text-[#e9e7e0]'
                : 'border-[#2d333b] bg-[#14171a] text-[#8b9098]'
            }`}
          >
            Phiếu Nhập kho
          </button>
          <button
            type="button"
            onClick={() => setIoType('out')}
            className={`py-2.5 px-4 border text-xs font-medium text-left cursor-pointer transition-colors ${
              ioType === 'out'
                ? 'border-[#ff7a29] bg-[#241f1c] text-[#e9e7e0]'
                : 'border-[#2d333b] bg-[#14171a] text-[#8b9098]'
            }`}
          >
            Phiếu Xuất kho
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3.5">
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Loại Container / Phương tiện</label>
            <select
              value={contType}
              onChange={(e) => setContType(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            >
              {CONTAINER_TYPES.map((ct) => (
                <option key={ct.value} value={ct.value}>
                  {ct.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Số xe (Đầu kéo / Xe tải)</label>
            <input
              type="text"
              value={truck}
              onChange={(e) => setTruck(e.target.value)}
              placeholder="VD: 51C-123.45"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Số container</label>
            <input
              type="text"
              value={cont}
              onChange={(e) => setCont(e.target.value)}
              placeholder="VD: TEMU1234567"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Số seal niêm phong</label>
            <input
              type="text"
              value={seal}
              onChange={(e) => setSeal(e.target.value)}
              placeholder="VD: SL-9081234"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Người giao / nhận hàng</label>
            <input
              type="text"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              placeholder="Họ và tên"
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
            <label className="block text-[11px] text-[#8b9098] mb-1">Ngày giờ thực hiện</label>
            <input
              type="datetime-local"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1">Ghi chú phiếu</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ghi chú thêm về chuyến hàng"
              className="w-full bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs text-[#e9e7e0]"
            />
          </div>
        </div>

        {/* Pallet Multi-Select */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="block text-[11px] text-[#8b9098]">
              Danh sách Pallet xuất / nhập chi tiết (Tự động chặn hàng Biệt trữ QC &amp; Lô hết hạn)
            </label>
            {ioType === 'out' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleApplyStrategy('FIFO')}
                  className={`px-2.5 py-1 text-[11px] border font-medium cursor-pointer transition-colors ${
                    strategy === 'FIFO'
                      ? 'border-[#ff7a29] bg-[#ff7a29] text-[#111417]'
                      : 'border-[#33383e] bg-[#20252b] text-[#e9e7e0] hover:border-[#ff7a29]'
                  }`}
                >
                  Đề xuất FIFO (Nhập trước)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyStrategy('LIFO')}
                  className={`px-2.5 py-1 text-[11px] border font-medium cursor-pointer transition-colors ${
                    strategy === 'LIFO'
                      ? 'border-[#ff7a29] bg-[#ff7a29] text-[#111417]'
                      : 'border-[#33383e] bg-[#20252b] text-[#e9e7e0] hover:border-[#ff7a29]'
                  }`}
                >
                  Đề xuất LIFO (Mới nhất trước)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyStrategy('FEFO')}
                  className={`px-2.5 py-1 text-[11px] border font-medium cursor-pointer transition-colors ${
                    strategy === 'FEFO'
                      ? 'border-[#ff7a29] bg-[#ff7a29] text-[#111417]'
                      : 'border-[#33383e] bg-[#20252b] text-[#e9e7e0] hover:border-[#ff7a29]'
                  }`}
                >
                  Đề xuất FEFO (Hết hạn trước)
                </button>
              </div>
            )}
          </div>
          <div className="border border-[#2d333b] bg-[#14171a] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={palletSearch}
                onChange={(e) => setPalletSearch(e.target.value)}
                placeholder="Tìm nhanh theo mã pallet, mã lô (Lot), LPN hoặc mặt hàng..."
                className="flex-1 min-w-[200px] bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
              />
              <button
                type="button"
                onClick={() => {
                  setStrategy('MANUAL');
                  const valid = visiblePalletChoices.filter((p) => !isBlockedForOutbound(p));
                  setSelectedIds(valid.map((p) => p.id));
                }}
                className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-xs px-3 py-1.5 text-[#c8ccd2] inline-flex items-center gap-1 cursor-pointer"
              >
                <CheckSquare className="w-3.5 h-3.5" />
                Chọn tất cả hợp lệ
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  setPdaVerifiedIds([]);
                  setPdaAlert(null);
                }}
                className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-xs px-3 py-1.5 text-[#c8ccd2] inline-flex items-center gap-1 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Bỏ chọn
              </button>
            </div>

            <div className="max-h-56 overflow-y-auto space-y-1">
              {visiblePalletChoices.map((p) => {
                const checked = selectedIds.includes(p.id);
                const blockedReason = isBlockedForOutbound(p);
                const verified = pdaVerifiedIds.includes(p.id);
                const pAbc = abcResult.classMap.get(p.id) || p.abcClass;
                return (
                  <div
                    key={p.id}
                    onClick={() => toggleSelectPallet(p)}
                    className={`grid grid-cols-[24px_110px_135px_1fr_65px_95px_90px_115px] items-center gap-2 px-2.5 py-2 border text-xs font-mono-tabular transition-colors ${
                      blockedReason
                        ? 'border-[#3a2626] bg-[#1a1314] opacity-75 cursor-not-allowed'
                        : checked
                        ? 'border-[#ff7a29] bg-[#ff7a29]/10 cursor-pointer'
                        : 'border-[#252a30] bg-[#191d22] hover:border-[#3c434d] cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!!blockedReason}
                      onChange={() => {}}
                      className="accent-[#ff7a29] pointer-events-none"
                    />
                    <span className="font-semibold text-[#ff7a29] flex items-center gap-1">
                      {blockedReason && <Lock className="w-3 h-3 text-[#e07a7a] shrink-0" />}
                      {p.code}
                    </span>
                    <span className="text-[11px] text-[#8b9098] truncate">
                      {p.lotNumber || '—'} · {fmtDate(p.expiry)}
                    </span>
                    <span className="font-sans text-[#e9e7e0] truncate">
                      {p.name}
                      {blockedReason && (
                        <span className="ml-2 text-[11px] text-[#e07a7a] font-medium">
                          [{blockedReason}]
                        </span>
                      )}
                      {verified && !blockedReason && (
                        <span className="ml-2 text-[11px] text-[#7fae7a] font-medium">
                          [PDA OK]
                        </span>
                      )}
                    </span>
                    <span
                      className={`text-[11px] font-semibold ${
                        pAbc === 'A'
                          ? 'text-[#ff7a29]'
                          : pAbc === 'B'
                          ? 'text-[#4d8fb5]'
                          : 'text-[#8b9098]'
                      }`}
                    >
                      {pAbc ? `Nhóm ${pAbc}` : '—'}
                    </span>
                    <span className="text-[#8b9098]">
                      {p.qty} {p.unit}
                    </span>
                    <span className="text-[#8b9098]">
                      {(p.qty * (p.unitWeight || 0)).toLocaleString('vi-VN')} kg
                    </span>
                    <span className="text-right text-[#e9e7e0]">
                      {fmtVND(p.qty * (p.price || 0))}
                    </span>
                  </div>
                );
              })}
              {visiblePalletChoices.length === 0 && (
                <div className="py-4 text-center text-xs text-[#8b9098]">
                  Không có pallet khả dụng trong kho.
                </div>
              )}
            </div>
          </div>

          {ioType === 'out' && selectedPallets.length > 0 && (
            <div className="border border-[#2d333b] bg-[#12161a] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[#ff7a29]">
                  <ScanBarcode className="w-4 h-4" />
                  <span>Bước 8 (SOP-WMS-01): Quét PDA xác nhận chống xuất nhầm lô</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-[#8b9098]">
                  Đã xác nhận: <b className="text-[#e9e7e0]">{pdaVerifiedIds.length}/{selectedPallets.length}</b> pallet
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={pdaScanInput}
                  onChange={(e) => setPdaScanInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handlePdaVerifyScan();
                    }
                  }}
                  placeholder="Quét mã LPN / Pallet / Lot trên thiết bị PDA..."
                  className="flex-1 min-w-[220px] bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                />
                <button
                  type="button"
                  onClick={() => handlePdaVerifyScan()}
                  className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-3 py-1.5 text-xs cursor-pointer"
                >
                  Kiểm tra PDA
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-[#8b9098]">Quét nhanh tem LPN đã chọn:</span>
                {selectedPallets.map((sp) => {
                  const ok = pdaVerifiedIds.includes(sp.id);
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => handlePdaVerifyScan(sp.lpnCode || sp.code)}
                      className={`px-2 py-1 border font-mono-tabular inline-flex items-center gap-1 cursor-pointer ${
                        ok
                          ? 'border-[#5ca46c] bg-[#5ca46c]/15 text-[#7fae7a]'
                          : 'border-[#33383e] bg-[#1e2329] text-[#c8ccd2] hover:border-[#ff7a29]'
                      }`}
                    >
                      {ok ? <CheckCircle2 className="w-3 h-3" /> : <ScanBarcode className="w-3 h-3" />}
                      {sp.lpnCode || sp.code}
                    </button>
                  );
                })}
              </div>

              {pdaAlert && (
                <div
                  className={`flex items-center gap-2 px-3 py-2 text-xs border ${
                    pdaAlert.kind === 'ok'
                      ? 'border-[#5ca46c]/50 bg-[#5ca46c]/10 text-[#7fae7a]'
                      : 'border-[#c94f4f]/60 bg-[#c94f4f]/15 text-[#e07a7a]'
                  }`}
                >
                  {pdaAlert.kind === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                  )}
                  <span>{pdaAlert.text}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-6 bg-[#ff7a29]/[0.06] border border-[#ff7a29]/25 px-3.5 py-2 text-xs text-[#c8ccd2] font-mono-tabular">
            <span>
              Đã chọn: <b className="text-[#ff7a29]">{selectedPallets.length}</b> pallet
            </span>
            <span>
              Tổng số lượng: <b className="text-[#e9e7e0]">{calcQty.toLocaleString('vi-VN')}</b>
            </span>
            <span>
              Tổng trọng lượng: <b className="text-[#e9e7e0]">{calcWgt.toLocaleString('vi-VN')} kg</b>
            </span>
            <span>
              Tổng trị giá: <b className="text-[#ff7a29]">{fmtVND(calcVal)}</b>
            </span>
          </div>
        </div>

        {/* E-Signature + Photos */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1.5">
              Ký xác nhận online (Chữ ký nét trắng)
            </label>
            <div className="border border-dashed border-[#3a4048] bg-[#0f1215] p-3 inline-block max-w-full">
              <canvas
                ref={sigCanvasRef}
                width={460}
                height={150}
                className="bg-[#111316] border border-[#2d333b] cursor-crosshair touch-none max-w-full block"
              />
              <div className="flex items-center gap-3 mt-2">
                <button
                  type="button"
                  onClick={clearSignature}
                  className="bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] text-xs px-2.5 py-1 text-[#c8ccd2] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Xóa chữ ký vẽ lại
                </button>
                <span className="text-[11px] text-[#8b9098]">
                  Dùng chuột hoặc cảm ứng ngón tay để ký
                </span>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#8b9098] mb-1.5">
              Ảnh chụp tình trạng seal &amp; hàng hóa
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 bg-[#20252b] hover:bg-[#2a3038] border border-[#33383e] px-3 py-2 text-xs text-[#c8ccd2] cursor-pointer">
                <Plus className="w-3.5 h-3.5 text-[#ff7a29]" />
                <span>Tải ảnh hiện trường</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handlePhotoUpload}
                  className="hidden"
                />
              </label>

              {photos.map((ph, idx) => (
                <div key={idx} className="relative inline-block">
                  <img
                    src={ph.dataUrl}
                    alt={ph.name}
                    referrerPolicy="no-referrer"
                    onClick={() => onOpenImage(ph.dataUrl)}
                    className="w-14 h-14 object-cover border border-[#33383e] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#c94f4f] text-white text-[10px] flex items-center justify-center cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="submit"
            className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-5 py-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Truck className="w-4 h-4" />
            Lưu phiếu giao nhận &amp; Chữ ký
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
              className={`text-xs inline-flex items-center gap-1.5 ${
                formMsg.kind === 'ok' ? 'text-[#7fae7a]' : 'text-[#e8b84b]'
              }`}
            >
              {formMsg.kind === 'err' && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
              {formMsg.text}
            </span>
          )}
        </div>
      </form>

      {/* Slip History */}
      <div className="bg-[#171b1f] border border-[#2d333b] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#ff7a29]">
            Lịch sử phiếu nhập / xuất &amp; Ký nhận
          </h3>
          <div className="flex flex-wrap items-center gap-2.5 flex-1 max-w-xl justify-end">
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Tìm số xe, số cont, mã pallet, tên người ký..."
              className="flex-1 min-w-[200px] bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <select
              value={historyFilter}
              onChange={(e) => setHistoryFilter(e.target.value as typeof historyFilter)}
              className="bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-3 py-1.5 text-xs text-[#e9e7e0]"
            >
              <option value="all">Tất cả phiếu</option>
              <option value="in">Chỉ nhập kho</option>
              <option value="out">Chỉ xuất kho</option>
            </select>
          </div>
        </div>

        <div className="space-y-3">
          {filteredRecords.map((r) => (
            <div
              key={r.id}
              className="bg-[#1b2025] border border-[#2d333b] p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4"
            >
              <div className="flex gap-2 shrink-0">
                {r.photos.length > 0 ? (
                  r.photos.map((ph, idx) => (
                    <img
                      key={idx}
                      src={ph.dataUrl}
                      alt={ph.name}
                      referrerPolicy="no-referrer"
                      onClick={() => onOpenImage(ph.dataUrl)}
                      className="w-12 h-12 object-cover border border-[#33383e] cursor-pointer"
                    />
                  ))
                ) : (
                  <div className="w-12 h-12 border border-dashed border-[#33383e] flex items-center justify-center text-[10px] text-[#8b9098] text-center">
                    Không ảnh
                  </div>
                )}
              </div>

              <div className="flex-1 text-xs text-[#9aa0a8] space-y-1">
                <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
                  <span
                    className={`font-semibold ${
                      r.type === 'in' ? 'text-[#4d8fb5]' : 'text-[#ff7a29]'
                    }`}
                  >
                    {r.type === 'in' ? 'Nhập kho' : 'Xuất kho'}
                    {r.strategy ? ` (${r.strategy})` : ''}
                  </span>
                  <span>·</span>
                  <span className="text-[#e9e7e0]">{r.time ? r.time.replace('T', ' ') : '—'}</span>
                  <span>·</span>
                  <span className="text-[#e8b84b]">{r.contType}</span>
                </div>
                <div className="font-mono-tabular">
                  Xe: <b className="text-[#e9e7e0]">{r.truck || '—'}</b> · Cont:{' '}
                  <b className="text-[#e9e7e0]">{r.cont || '—'}</b> · Seal:{' '}
                  <b className="text-[#e9e7e0]">{r.seal || '—'}</b>
                </div>
                <div>
                  Người ký: <b className="text-[#e9e7e0]">{r.person}</b> (CCCD:{' '}
                  <span className="font-mono-tabular">{r.cccd || '—'}</span>)
                </div>
                <div className="font-mono-tabular">
                  Tổng trị giá: <b className="text-[#ff7a29]">{fmtVND(r.totalVal)}</b> · Tổng KL:{' '}
                  <b className="text-[#e9e7e0]">{(r.totalWgt || 0).toLocaleString('vi-VN')} kg</b>
                </div>
                {r.palletsInfo.length > 0 && (
                  <div className="font-mono-tabular text-[#c8ccd2]">
                    Pallet ({r.totalPallets}):{' '}
                    {r.palletsInfo
                      .map((p) => (p.lotNumber ? `${p.code} [${p.lotNumber}]` : p.code))
                      .join(', ')}
                  </div>
                )}
                {r.note && <div>Ghi chú: {r.note}</div>}
              </div>

              {r.signature && (
                <div className="shrink-0">
                  <div className="text-[10px] text-[#8b9098] mb-1">Chữ ký xác nhận</div>
                  <img
                    src={r.signature}
                    alt="Chữ ký"
                    referrerPolicy="no-referrer"
                    onClick={() => onOpenImage(r.signature!)}
                    className="h-12 border border-[#33383e] bg-[#0c0e10] cursor-pointer"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => onDeleteIoRecord(r.id)}
                className="bg-[#c94f4f]/15 hover:bg-[#c94f4f] border border-[#c94f4f]/40 text-[#e07a7a] hover:text-white px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Xóa
              </button>
            </div>
          ))}

          {filteredRecords.length === 0 && (
            <div className="p-8 text-center text-xs text-[#8b9098]">
              Chưa có phiếu nhập/xuất nào.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
