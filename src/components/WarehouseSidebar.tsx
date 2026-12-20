import React, { useMemo, useState } from 'react';
import {
  OrientMode,
  PalletRecord,
  WarehouseLayout,
  WarehouseParams,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  WAREHOUSE_ZONES,
  clamp0,
  computeAbcClassification,
  fmtDate,
  fmtVND,
  getZoneCodeLetter,
  lettersToNumber,
  locLabel,
  palletStatus,
  rclToSlotIndex,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import { ArrowRightLeft, Layers, Search, X } from 'lucide-react';
import { getCategoryLabel } from '../utils/gs1Barcode';

interface WarehouseSidebarProps {
  zoneId: WarehouseZoneId;
  params: WarehouseParams;
  layout: WarehouseLayout;
  pallets: PalletRecord[];
  slotAssignments: Map<string, number>;
  onUpdateParams: (next: WarehouseParams) => void;
  onHighlightSlot: (slotIdx: number | null, label: string | null, palletId: string | null) => void;
  onRelocateByLocation: (palletId: string, toSlot: number) => void;
  onAutoArrangeAbc: () => void;
}

export const WarehouseSidebar: React.FC<WarehouseSidebarProps> = ({
  zoneId,
  params,
  layout,
  pallets,
  slotAssignments,
  onUpdateParams,
  onHighlightSlot,
  onRelocateByLocation,
  onAutoArrangeAbc,
}) => {
  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMsg, setSearchMsg] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);
  const [foundPallet, setFoundPallet] = useState<{
    pallet: PalletRecord;
    locStr: string;
    slotIdx: number | null;
  } | null>(null);
  const [moveTargetInput, setMoveTargetInput] = useState('');
  const [moveError, setMoveError] = useState<string | null>(null);

  const setNumField = (key: keyof WarehouseParams, raw: string) => {
    const val = clamp0(parseFloat(raw));
    onUpdateParams({ ...params, [key]: val });
  };

  const setOrient = (orientation: OrientMode) => {
    onUpdateParams({ ...params, orientation });
  };

  const zoneLetter = getZoneCodeLetter(zoneId);
  const pad2 = (n: number) => String(n).padStart(2, '0');

  const parseLocationCode = (raw: string): number | null => {
    const cleaned = raw.trim();
    if (!cleaned || layout.total <= 0) return null;

    // New format: [Khu]-[Dãy]-[Khoang]-[Tầng], e.g. A-03-05-02
    const newMatch = cleaned.match(/^([A-Za-z])\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (newMatch) {
      const letter = newMatch[1].toUpperCase();
      if (letter !== 'A' && letter !== 'B' && letter !== 'C') return null;
      const rowIdx = parseInt(newMatch[2], 10) - 1;
      const colIdx = parseInt(newMatch[3], 10) - 1;
      const lvlIdx = parseInt(newMatch[4], 10) - 1;
      if (
        rowIdx < 0 ||
        rowIdx >= layout.numRows ||
        colIdx < 0 ||
        colIdx >= layout.perRow ||
        lvlIdx < 0 ||
        lvlIdx >= layout.levels
      ) {
        return null;
      }
      return rclToSlotIndex(rowIdx, colIdx, lvlIdx, layout);
    }

    // Legacy format fallback: e.g. A1-T1
    const m = cleaned.match(/^([A-Za-z]+)\s*-?\s*(\d+)(?:\s*-?\s*[Tt]\s*(\d+))?$/);
    if (!m) return null;
    const rowIdx = lettersToNumber(m[1]) - 1;
    const colIdx = parseInt(m[2], 10) - 1;
    const lvlIdx = m[3] !== undefined ? parseInt(m[3], 10) - 1 : 0;
    if (
      rowIdx < 0 ||
      rowIdx >= layout.numRows ||
      colIdx < 0 ||
      colIdx >= layout.perRow ||
      lvlIdx < 0 ||
      lvlIdx >= layout.levels
    ) {
      return null;
    }
    return rclToSlotIndex(rowIdx, colIdx, lvlIdx, layout);
  };

  const handleSearch = () => {
    const raw = searchQuery.trim();
    setMoveError(null);
    if (!raw) {
      handleClearSearch();
      return;
    }

    const q = raw.toLowerCase();
    let matched = pallets.find(
      (p) =>
        p.code.toLowerCase() === q ||
        (p.skuCode || '').toLowerCase() === q ||
        (p.lpnCode || '').toLowerCase() === q ||
        (p.lotNumber || '').toLowerCase() === q
    );
    if (!matched) {
      const candidates = pallets.filter(
        (p) =>
          p.code.toLowerCase().includes(q) ||
          (p.skuCode || '').toLowerCase().includes(q) ||
          (p.gs1Barcode || '').toLowerCase().includes(q) ||
          (p.lpnCode || '').toLowerCase().includes(q) ||
          (p.lotNumber || '').toLowerCase().includes(q)
      );
      if (candidates.length === 1) matched = candidates[0];
    }

    if (matched) {
      const st = palletStatus(matched);
      if (st.out) {
        onHighlightSlot(null, null, null);
        setSearchMsg({ text: `Pallet ${matched.code} đã xuất kho.`, kind: 'err' });
        setFoundPallet({ pallet: matched, locStr: 'Đã xuất', slotIdx: null });
        return;
      }
      const sIdx = slotAssignments.get(matched.id) ?? null;
      if (sIdx === null) {
        onHighlightSlot(null, null, null);
        setSearchMsg({ text: `Pallet ${matched.code} vượt sức chứa sơ đồ 3D.`, kind: 'err' });
        setFoundPallet({ pallet: matched, locStr: 'Ngoài sơ đồ', slotIdx: null });
        return;
      }
      const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
      const lbl = locLabel(row, col, lvl, zoneId);
      onHighlightSlot(sIdx, `${matched.code} · ${lbl}`, matched.id);
      setSearchMsg({ text: `Pallet ${matched.code} tại ${lbl}`, kind: 'ok' });
      setFoundPallet({ pallet: matched, locStr: lbl, slotIdx: sIdx });
      return;
    }

    const locIdx = parseLocationCode(raw);
    if (locIdx !== null) {
      const { row, col, lvl } = slotIndexToRCL(locIdx, layout);
      const lbl = locLabel(row, col, lvl, zoneId);
      const occupant = pallets.find(
        (p) => !palletStatus(p).out && slotAssignments.get(p.id) === locIdx
      );
      onHighlightSlot(locIdx, occupant ? `${occupant.code} · ${lbl}` : lbl, occupant?.id ?? null);
      if (occupant) {
        setFoundPallet({ pallet: occupant, locStr: lbl, slotIdx: locIdx });
        setSearchMsg({ text: `Vị trí ${lbl}: Có pallet ${occupant.code}`, kind: 'ok' });
      } else {
        setFoundPallet(null);
        setSearchMsg({ text: `Vị trí ${lbl}: Ô còn trống.`, kind: 'ok' });
      }
      return;
    }

    setFoundPallet(null);
    setSearchMsg({ text: 'Không tìm thấy pallet hoặc vị trí phù hợp.', kind: 'err' });
  };

  const handleClearSearch = () => {
    setSearchMsg(null);
    setFoundPallet(null);
    setMoveError(null);
    onHighlightSlot(null, null, null);
  };

  const handleMoveToLocation = () => {
    if (!foundPallet || foundPallet.slotIdx === null) return;
    const dstIdx = parseLocationCode(moveTargetInput);
    if (dstIdx === null) {
      setMoveError(
        `Mã vị trí không hợp lệ (VD: ${zoneLetter}-01-01-01, dãy 01–${pad2(layout.numRows)}, khoang 01–${pad2(layout.perRow)}, tầng 01–${pad2(layout.levels)}).`
      );
      return;
    }
    if (dstIdx === foundPallet.slotIdx) {
      setMoveError('Pallet đang ở sẵn vị trí này.');
      return;
    }
    setMoveError(null);
    onRelocateByLocation(foundPallet.pallet.id, dstIdx);
    const { row, col, lvl } = slotIndexToRCL(dstIdx, layout);
    const nextLbl = locLabel(row, col, lvl, zoneId);
    setFoundPallet({ ...foundPallet, locStr: nextLbl, slotIdx: dstIdx });
    setSearchMsg({ text: `Đang chuyển ${foundPallet.pallet.code} tới ${nextLbl}`, kind: 'ok' });
    setMoveTargetInput('');
  };

  const rangeHint =
    layout.numRows > 0 && layout.perRow > 0 && layout.levels > 0
      ? `Phạm vi: Khu ${zoneLetter} · Dãy 01–${pad2(layout.numRows)} · Khoang 01–${pad2(layout.perRow)} · Tầng 01–${pad2(layout.levels)}`
      : 'Kích thước chưa đủ để xếp kệ.';

  return (
    <aside className="w-full lg:w-[340px] shrink-0 bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-4 overflow-y-auto space-y-5">
      <div>
        <h2 className="font-display text-lg font-bold tracking-tight text-[#0f172a]">
          {zoneMeta.label} · {zoneMeta.rule}
        </h2>
        <p className="text-xs text-[#64748b] mt-1 leading-relaxed">
          {zoneMeta.ruleDesc}
        </p>
      </div>

      {/* Phân tích ABC (80/20) & Sắp xếp kệ */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#0f766e]">
            Phân tích ABC (80/20)
          </span>
          <span className="text-[11px] font-mono-tabular text-[#64748b]">
            {abcResult.totalItems} pallet tồn
          </span>
        </div>
        <div className="grid grid-cols-3 border border-[#dbe3ec] rounded-lg bg-[#f8fafc] divide-x divide-[#dbe3ec] text-xs font-mono-tabular overflow-hidden">
          <div className="p-2.5">
            <div className="text-[10px] text-[#0f766e] font-semibold">Nhóm A · Tầng giữa</div>
            <div className="text-sm font-bold text-[#0f172a] mt-0.5">
              {abcResult.summary.A.count}
            </div>
            <div className="text-[10px] text-[#64748b]">
              {abcResult.summary.A.valuePct.toFixed(0)}% GT
            </div>
            <div className="text-[10px] text-[#475569] mt-0.5 truncate" title={fmtVND(abcResult.summary.A.value)}>
              {abcResult.summary.A.value.toLocaleString('vi-VN')} VNĐ
            </div>
          </div>
          <div className="p-2.5">
            <div className="text-[10px] text-[#0284c7] font-semibold">Nhóm B · Tầng dưới</div>
            <div className="text-sm font-bold text-[#0f172a] mt-0.5">
              {abcResult.summary.B.count}
            </div>
            <div className="text-[10px] text-[#64748b]">
              {abcResult.summary.B.valuePct.toFixed(0)}% GT
            </div>
            <div className="text-[10px] text-[#475569] mt-0.5 truncate" title={fmtVND(abcResult.summary.B.value)}>
              {abcResult.summary.B.value.toLocaleString('vi-VN')} VNĐ
            </div>
          </div>
          <div className="p-2.5">
            <div className="text-[10px] text-[#475569] font-semibold">Nhóm C · Tầng trên</div>
            <div className="text-sm font-bold text-[#0f172a] mt-0.5">
              {abcResult.summary.C.count}
            </div>
            <div className="text-[10px] text-[#64748b]">
              {abcResult.summary.C.valuePct.toFixed(0)}% GT
            </div>
            <div className="text-[10px] text-[#475569] mt-0.5 truncate" title={fmtVND(abcResult.summary.C.value)}>
              {abcResult.summary.C.value.toLocaleString('vi-VN')} VNĐ
            </div>
          </div>
        </div>
        <div className="text-[11px] font-mono-tabular text-[#475569]">
          Tổng giá trị tồn: <b className="text-[#0f172a]">{abcResult.totalValue.toLocaleString('vi-VN')} VNĐ</b>
        </div>
        {zoneMeta.rule === 'LIFO' && (
          <p className="text-[11px] text-[#64748b] leading-relaxed">
            Khu B (LIFO) xếp theo trọng lượng: nặng dưới, nhẹ trên (không dùng ABC chọn tầng).
          </p>
        )}
        <button
          type="button"
          onClick={onAutoArrangeAbc}
          className="w-full bg-[#f0fdfa] hover:bg-[#ccfbf1] border border-[#99f6e4] text-[#0f766e] rounded-lg py-2 px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <Layers className="w-3.5 h-3.5" />
          Sắp xếp kệ 3D ({zoneMeta.rule})
        </button>
      </section>

      {/* Tìm pallet / vị trí */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2.5">
        <div className="text-xs font-semibold text-[#0f766e]">Tìm pallet / vị trí</div>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearch();
            }}
            placeholder={`PL-0001, LOT-..., LPN-... hoặc ${zoneLetter}-01-01-01`}
            className="flex-1 min-w-0 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:bg-white focus:outline-none rounded-lg px-2.5 py-2 text-xs font-mono-tabular text-[#0f172a]"
          />
          <button
            type="button"
            onClick={handleSearch}
            className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3 py-2 rounded-lg text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
            Tìm
          </button>
        </div>

        {searchMsg && (
          <div
            className={`text-xs font-medium ${
              searchMsg.kind === 'ok' ? 'text-[#15803d]' : 'text-[#b45309]'
            }`}
          >
            {searchMsg.text}
          </div>
        )}

        <div className="text-[11px] font-mono-tabular text-[#64748b]">{rangeHint}</div>

        <button
          type="button"
          onClick={handleClearSearch}
          className="w-full border border-[#cbd5e1] hover:border-[#94a3b8] bg-[#f8fafc] hover:bg-[#f1f5f9] text-[#475569] hover:text-[#0f172a] rounded-lg py-1.5 text-xs inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
          Xóa làm nổi bật
        </button>

        {foundPallet && (
          <div className="bg-[#f8fafc] border border-[#0f766e]/40 rounded-lg p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between font-mono-tabular">
              <span className="text-sm font-bold text-[#0f172a]">{foundPallet.pallet.code}</span>
              <span className="text-sm font-bold text-[#0f766e]">{foundPallet.locStr}</span>
            </div>
            <div className="text-[#0f172a] font-semibold text-[13px]">
              {foundPallet.pallet.name}
            </div>
            <div className="space-y-1 text-[#64748b]">
              {foundPallet.pallet.skuCode && (
                <div className="flex justify-between gap-2">
                  <span>Mã SKU</span>
                  <b className="text-[#0f766e] font-mono-tabular truncate">
                    {foundPallet.pallet.skuCode}
                  </b>
                </div>
              )}
              {foundPallet.pallet.category && (
                <div className="flex justify-between gap-2">
                  <span>Phân loại</span>
                  <b className="text-[#0f172a] truncate">
                    {getCategoryLabel(foundPallet.pallet.category)}
                  </b>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span>Mã lô / LPN</span>
                <b className="text-[#0f172a] font-mono-tabular truncate">
                  {foundPallet.pallet.lotNumber || '—'} · {foundPallet.pallet.lpnCode || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Phân nhóm ABC</span>
                <b className="text-[#0f766e] font-mono-tabular">
                  Nhóm {abcResult.classMap.get(foundPallet.pallet.id) || 'C'}
                </b>
              </div>
              {(() => {
                const lotVal = abcResult.lotValueMap?.get(foundPallet.pallet.id);
                const lotPct = abcResult.lotValuePctMap?.get(foundPallet.pallet.id);
                if (typeof lotVal !== 'number' || typeof lotPct !== 'number') return null;
                return (
                  <div className="text-[10px] font-mono-tabular text-[#475569] text-right">
                    Giá trị lô: {lotVal.toLocaleString('vi-VN')} VNĐ ({lotPct.toFixed(1)}% tổng)
                  </div>
                );
              })()}
              <div className="flex justify-between gap-2">
                <span>Kiểm soát QC</span>
                <b
                  className={`font-medium ${
                    palletStatus(foundPallet.pallet).effectiveQc === 'locked'
                      ? 'text-[#b91c1c]'
                      : palletStatus(foundPallet.pallet).effectiveQc === 'quarantine'
                      ? 'text-[#b45309]'
                      : 'text-[#15803d]'
                  }`}
                >
                  {palletStatus(foundPallet.pallet).effectiveQc === 'locked'
                    ? 'Khóa hết hạn'
                    : palletStatus(foundPallet.pallet).effectiveQc === 'quarantine'
                    ? 'Biệt trữ QC'
                    : 'Đạt chuẩn (Available)'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Số lượng</span>
                <b className="text-[#0f172a] font-mono-tabular">
                  {foundPallet.pallet.qty} {foundPallet.pallet.unit}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Trọng lượng</span>
                <b className="text-[#0f172a] font-mono-tabular">
                  {(
                    (foundPallet.pallet.qty || 0) * (foundPallet.pallet.unitWeight || 0)
                  ).toLocaleString('vi-VN')}{' '}
                  kg
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Thành tiền</span>
                <b className="text-[#0f172a] font-mono-tabular">
                  {fmtVND((foundPallet.pallet.qty || 0) * (foundPallet.pallet.price || 0))}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Hạn sử dụng</span>
                <b className="text-[#0f172a] font-mono-tabular">
                  {fmtDate(foundPallet.pallet.expiry)}
                </b>
              </div>
            </div>

            <div className="pt-2 border-t border-[#e2e8f0] space-y-1 text-[#64748b]">
              <div className="text-[11px] font-semibold text-[#0f766e]">Thông tin giao nhận</div>
              <div className="flex justify-between gap-2">
                <span>Người nhận</span>
                <b className="text-[#0f172a] font-medium">
                  {foundPallet.pallet.receiverName || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Người giao</span>
                <b className="text-[#0f172a] font-medium">
                  {foundPallet.pallet.delivererName || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Biển số xe</span>
                <b className="text-[#0f172a] font-mono-tabular">
                  {foundPallet.pallet.truckPlate || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Công ty giao</span>
                <b className="text-[#0f172a] font-medium">{foundPallet.pallet.company || '—'}</b>
              </div>
            </div>

            {foundPallet.slotIdx !== null && (
              <div className="pt-2 border-t border-[#e2e8f0] space-y-1.5">
                <div className="text-[11px] text-[#475569]">
                  Chuyển nhanh bằng xe nâng 3D tới vị trí:
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={moveTargetInput}
                    onChange={(e) => setMoveTargetInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleMoveToLocation();
                    }}
                    placeholder={`VD: ${zoneLetter}-02-01-01`}
                    className="flex-1 min-w-0 bg-white border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none rounded-lg px-2 py-1.5 text-xs font-mono-tabular text-[#0f172a]"
                  />
                  <button
                    type="button"
                    onClick={handleMoveToLocation}
                    className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    Chuyển
                  </button>
                </div>
                {moveError && <div className="text-[11px] text-[#b45309]">{moveError}</div>}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Hướng sắp xếp dãy kệ */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2">
        <div className="text-xs font-semibold text-[#0f766e]">Hướng sắp xếp dãy kệ</div>
        <div className="space-y-2">
          <label
            className={`flex items-start gap-2.5 p-2.5 border rounded-lg cursor-pointer transition-colors ${
              params.orientation === 'length'
                ? 'border-[#0f766e] bg-[#f0fdfa] text-[#0f172a]'
                : 'border-[#dbe3ec] bg-[#f8fafc] text-[#475569]'
            }`}
          >
            <input
              type="radio"
              name="orient"
              checked={params.orientation === 'length'}
              onChange={() => setOrient('length')}
              className="mt-0.5 accent-[#0f766e]"
            />
            <span className="text-xs leading-snug">
              <span className="block font-semibold text-[#0f172a]">Theo chiều dài (L)</span>
              <span className="block text-[11px] text-[#64748b] mt-0.5">
                Pallet nối dài dọc theo L, các dãy xếp cạnh nhau theo W
              </span>
            </span>
          </label>

          <label
            className={`flex items-start gap-2.5 p-2.5 border rounded-lg cursor-pointer transition-colors ${
              params.orientation === 'width'
                ? 'border-[#0f766e] bg-[#f0fdfa] text-[#0f172a]'
                : 'border-[#dbe3ec] bg-[#f8fafc] text-[#475569]'
            }`}
          >
            <input
              type="radio"
              name="orient"
              checked={params.orientation === 'width'}
              onChange={() => setOrient('width')}
              className="mt-0.5 accent-[#0f766e]"
            />
            <span className="text-xs leading-snug">
              <span className="block font-semibold text-[#0f172a]">Theo chiều rộng (W)</span>
              <span className="block text-[11px] text-[#64748b] mt-0.5">
                Pallet nối dài dọc theo W, các dãy xếp cạnh nhau theo L
              </span>
            </span>
          </label>
        </div>
      </section>

      {/* Kích thước kho */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2">
        <div className="text-xs font-semibold text-[#0f766e]">Kích thước kho</div>
        {(
          [
            ['Chiều dài (L)', 'L', 'm', 1, 0.5],
            ['Chiều rộng (W)', 'W', 'm', 1, 0.5],
            ['Chiều cao (H)', 'H', 'm', 1, 0.5],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#475569] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:bg-white focus:outline-none rounded-md px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#64748b]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Kích thước pallet */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2">
        <div className="text-xs font-semibold text-[#0f766e]">Kích thước pallet</div>
        {(
          [
            ['Dài (dọc theo dãy)', 'plL', 'm', 0.1, 0.1],
            ['Sâu (vào kệ)', 'plW', 'm', 0.1, 0.1],
            ['Cao (kể cả hàng)', 'plH', 'm', 0.1, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#475569] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:bg-white focus:outline-none rounded-md px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#64748b]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Thông số kệ & lối đi */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2">
        <div className="text-xs font-semibold text-[#0f766e]">Thông số kệ &amp; lối đi</div>
        {(
          [
            ['Lối đi xe nâng', 'aisle', 'm', 0, 0.1],
            ['Khe hở giữa tầng', 'lvlGap', 'm', 0, 0.05],
            ['Cách trần', 'topGap', 'm', 0, 0.1],
            ['Cách tường', 'wallGap', 'm', 0, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#475569] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:bg-white focus:outline-none rounded-md px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#64748b]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Tải trọng mỗi pallet */}
      <section className="pt-4 border-t border-[#eef2f6] space-y-2">
        <div className="text-xs font-semibold text-[#0f766e]">Tải trọng mỗi pallet</div>
        {(
          [
            ['Khối lượng hàng', 'wgtPerPallet', 'kg', 0, 10],
            ['Thể tích hàng', 'volPerPallet', 'm³', 0, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#475569] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:bg-white focus:outline-none rounded-md px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#64748b]">{unit}</span>
          </div>
        ))}
      </section>
    </aside>
  );
};
