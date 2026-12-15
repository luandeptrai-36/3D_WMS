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
  lettersToNumber,
  locLabel,
  numberToLetters,
  palletStatus,
  rclToSlotIndex,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import { ArrowRightLeft, Layers, Search, X } from 'lucide-react';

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

  const parseLocationCode = (raw: string): number | null => {
    const m = raw.trim().match(/^([A-Za-z]+)\s*-?\s*(\d+)(?:\s*-?\s*[Tt]\s*(\d+))?$/);
    if (!m || layout.total <= 0) return null;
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
        (p.lpnCode || '').toLowerCase() === q ||
        (p.lotNumber || '').toLowerCase() === q
    );
    if (!matched) {
      const candidates = pallets.filter(
        (p) =>
          p.code.toLowerCase().includes(q) ||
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
      const lbl = locLabel(row, col, lvl);
      onHighlightSlot(sIdx, `${matched.code} · ${lbl}`, matched.id);
      setSearchMsg({ text: `Pallet ${matched.code} tại ${lbl}`, kind: 'ok' });
      setFoundPallet({ pallet: matched, locStr: lbl, slotIdx: sIdx });
      return;
    }

    const locIdx = parseLocationCode(raw);
    if (locIdx !== null) {
      const { row, col, lvl } = slotIndexToRCL(locIdx, layout);
      const lbl = locLabel(row, col, lvl);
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
        `Mã vị trí không hợp lệ (VD: A1-T1, dãy A–${numberToLetters(layout.numRows)}, cột 1–${layout.perRow}, tầng 1–${layout.levels}).`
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
    const nextLbl = locLabel(row, col, lvl);
    setFoundPallet({ ...foundPallet, locStr: nextLbl, slotIdx: dstIdx });
    setSearchMsg({ text: `Đang chuyển ${foundPallet.pallet.code} tới ${nextLbl}`, kind: 'ok' });
    setMoveTargetInput('');
  };

  const rangeHint =
    layout.numRows > 0 && layout.perRow > 0 && layout.levels > 0
      ? `Phạm vi: Dãy A–${numberToLetters(layout.numRows)} · Cột 1–${layout.perRow} · Tầng 1–${layout.levels}`
      : 'Kích thước chưa đủ để xếp kệ.';

  return (
    <aside className="w-full lg:w-[325px] shrink-0 bg-[#171b1f] border-b lg:border-b-0 lg:border-r border-[#2d333b] p-4 overflow-y-auto space-y-5">
      <div>
        <h2 className="font-display text-xl font-semibold tracking-wide text-[#e9e7e0]">
          {zoneMeta.label} · {zoneMeta.rule}
        </h2>
        <p className="text-xs text-[#8b9098] mt-1 leading-relaxed">
          {zoneMeta.ruleDesc}
        </p>
      </div>

      {/* Phân tích ABC (80/20) & Sắp xếp kệ */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#ff7a29]">
            Phân tích ABC (80/20)
          </span>
          <span className="text-[11px] font-mono-tabular text-[#8b9098]">
            {abcResult.totalItems} pallet tồn
          </span>
        </div>
        <div className="grid grid-cols-3 border border-[#2d333b] bg-[#121518] divide-x divide-[#2d333b] text-xs font-mono-tabular">
          <div className="p-2">
            <div className="text-[10px] text-[#ff7a29] font-semibold">Nhóm A · Cửa</div>
            <div className="text-sm font-bold text-[#e9e7e0] mt-0.5">
              {abcResult.summary.A.count}
            </div>
            <div className="text-[10px] text-[#8b9098]">
              {abcResult.summary.A.valuePct.toFixed(0)}% GT
            </div>
          </div>
          <div className="p-2">
            <div className="text-[10px] text-[#4d8fb5] font-semibold">Nhóm B · Giữa</div>
            <div className="text-sm font-bold text-[#e9e7e0] mt-0.5">
              {abcResult.summary.B.count}
            </div>
            <div className="text-[10px] text-[#8b9098]">
              {abcResult.summary.B.valuePct.toFixed(0)}% GT
            </div>
          </div>
          <div className="p-2">
            <div className="text-[10px] text-[#9aa0a8] font-semibold">Nhóm C · Sau/Cao</div>
            <div className="text-sm font-bold text-[#e9e7e0] mt-0.5">
              {abcResult.summary.C.count}
            </div>
            <div className="text-[10px] text-[#8b9098]">
              {abcResult.summary.C.valuePct.toFixed(0)}% GT
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onAutoArrangeAbc}
          className="w-full bg-[#20252b] hover:bg-[#2a3038] border border-[#ff7a29]/70 text-[#ff7a29] hover:text-[#ff9b5c] py-2 px-3 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <Layers className="w-3.5 h-3.5" />
          Sắp xếp kệ 3D ({zoneMeta.rule} + ABC)
        </button>
      </section>

      {/* Tìm pallet / vị trí */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2.5">
        <div className="text-xs font-medium text-[#ff7a29]">Tìm pallet / vị trí</div>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearch();
            }}
            placeholder="PL-0001, LOT-..., LPN-... hoặc A1-T1"
            className="flex-1 min-w-0 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2.5 py-2 text-xs font-mono-tabular text-[#e9e7e0]"
          />
          <button
            type="button"
            onClick={handleSearch}
            className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-3 py-2 text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            Tìm
          </button>
        </div>

        {searchMsg && (
          <div
            className={`text-xs ${
              searchMsg.kind === 'ok' ? 'text-[#7fae7a]' : 'text-[#e8b84b]'
            }`}
          >
            {searchMsg.text}
          </div>
        )}

        <div className="text-[11px] font-mono-tabular text-[#8b9098]">{rangeHint}</div>

        <button
          type="button"
          onClick={handleClearSearch}
          className="w-full border border-[#33383e] hover:border-[#606770] text-[#9aa0a8] hover:text-[#e9e7e0] py-1.5 text-xs inline-flex items-center justify-center gap-1 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          Xóa làm nổi bật
        </button>

        {foundPallet && (
          <div className="bg-[#121518] border border-[#ff7a29]/70 p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between font-mono-tabular">
              <span className="text-sm font-bold text-[#e9e7e0]">{foundPallet.pallet.code}</span>
              <span className="text-sm font-bold text-[#ff7a29]">{foundPallet.locStr}</span>
            </div>
            <div className="text-[#e9e7e0] font-medium text-[13px]">
              {foundPallet.pallet.name}
            </div>
            <div className="space-y-1 text-[#8b9098]">
              <div className="flex justify-between gap-2">
                <span>Mã lô / LPN</span>
                <b className="text-[#e9e7e0] font-mono-tabular truncate">
                  {foundPallet.pallet.lotNumber || '—'} · {foundPallet.pallet.lpnCode || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Phân nhóm ABC</span>
                <b className="text-[#ff7a29] font-mono-tabular">
                  Nhóm {abcResult.classMap.get(foundPallet.pallet.id) || foundPallet.pallet.abcClass || 'C'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Kiểm soát QC</span>
                <b
                  className={`font-medium ${
                    palletStatus(foundPallet.pallet).effectiveQc === 'locked'
                      ? 'text-[#e07a7a]'
                      : palletStatus(foundPallet.pallet).effectiveQc === 'quarantine'
                      ? 'text-[#ff7a29]'
                      : 'text-[#7fae7a]'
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
                <b className="text-[#e9e7e0] font-mono-tabular">
                  {foundPallet.pallet.qty} {foundPallet.pallet.unit}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Trọng lượng</span>
                <b className="text-[#e9e7e0] font-mono-tabular">
                  {(
                    (foundPallet.pallet.qty || 0) * (foundPallet.pallet.unitWeight || 0)
                  ).toLocaleString('vi-VN')}{' '}
                  kg
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Thành tiền</span>
                <b className="text-[#e9e7e0] font-mono-tabular">
                  {fmtVND((foundPallet.pallet.qty || 0) * (foundPallet.pallet.price || 0))}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Hạn sử dụng</span>
                <b className="text-[#e9e7e0] font-mono-tabular">
                  {fmtDate(foundPallet.pallet.expiry)}
                </b>
              </div>
            </div>

            <div className="pt-2 border-t border-[#2a2f36] space-y-1 text-[#8b9098]">
              <div className="text-[11px] font-medium text-[#ff7a29]">Thông tin giao nhận</div>
              <div className="flex justify-between gap-2">
                <span>Người nhận</span>
                <b className="text-[#e9e7e0] font-medium">
                  {foundPallet.pallet.receiverName || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Người giao</span>
                <b className="text-[#e9e7e0] font-medium">
                  {foundPallet.pallet.delivererName || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Biển số xe</span>
                <b className="text-[#e9e7e0] font-mono-tabular">
                  {foundPallet.pallet.truckPlate || '—'}
                </b>
              </div>
              <div className="flex justify-between gap-2">
                <span>Công ty giao</span>
                <b className="text-[#e9e7e0] font-medium">{foundPallet.pallet.company || '—'}</b>
              </div>
            </div>

            {foundPallet.slotIdx !== null && (
              <div className="pt-2 border-t border-[#2a2f36] space-y-1.5">
                <div className="text-[11px] text-[#9aa0a8]">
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
                    placeholder="VD: B2-T1"
                    className="flex-1 min-w-0 bg-[#1d2228] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2 py-1.5 text-xs font-mono-tabular text-[#e9e7e0]"
                  />
                  <button
                    type="button"
                    onClick={handleMoveToLocation}
                    className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-2.5 py-1.5 text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    Chuyển
                  </button>
                </div>
                {moveError && <div className="text-[11px] text-[#e8b84b]">{moveError}</div>}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Hướng sắp xếp dãy kệ */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2">
        <div className="text-xs font-medium text-[#ff7a29]">Hướng sắp xếp dãy kệ</div>
        <div className="space-y-2">
          <label
            className={`flex items-start gap-2.5 p-2.5 border cursor-pointer transition-colors ${
              params.orientation === 'length'
                ? 'border-[#ff7a29] bg-[#20252b] text-[#e9e7e0]'
                : 'border-[#2d333b] bg-[#1a1e23] text-[#8b9098]'
            }`}
          >
            <input
              type="radio"
              name="orient"
              checked={params.orientation === 'length'}
              onChange={() => setOrient('length')}
              className="mt-0.5 accent-[#ff7a29]"
            />
            <span className="text-xs leading-snug">
              <span className="block font-medium text-[#e9e7e0]">Theo chiều dài (L)</span>
              <span className="block text-[11px] text-[#8b9098] mt-0.5">
                Pallet nối dài dọc theo L, các dãy xếp cạnh nhau theo W
              </span>
            </span>
          </label>

          <label
            className={`flex items-start gap-2.5 p-2.5 border cursor-pointer transition-colors ${
              params.orientation === 'width'
                ? 'border-[#ff7a29] bg-[#20252b] text-[#e9e7e0]'
                : 'border-[#2d333b] bg-[#1a1e23] text-[#8b9098]'
            }`}
          >
            <input
              type="radio"
              name="orient"
              checked={params.orientation === 'width'}
              onChange={() => setOrient('width')}
              className="mt-0.5 accent-[#ff7a29]"
            />
            <span className="text-xs leading-snug">
              <span className="block font-medium text-[#e9e7e0]">Theo chiều rộng (W)</span>
              <span className="block text-[11px] text-[#8b9098] mt-0.5">
                Pallet nối dài dọc theo W, các dãy xếp cạnh nhau theo L
              </span>
            </span>
          </label>
        </div>
      </section>

      {/* Kích thước kho */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2">
        <div className="text-xs font-medium text-[#ff7a29]">Kích thước kho</div>
        {(
          [
            ['Chiều dài (L)', 'L', 'm', 1, 0.5],
            ['Chiều rộng (W)', 'W', 'm', 1, 0.5],
            ['Chiều cao (H)', 'H', 'm', 1, 0.5],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#9aa0a8] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2 py-1 text-right text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#8b9098]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Kích thước pallet */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2">
        <div className="text-xs font-medium text-[#ff7a29]">Kích thước pallet</div>
        {(
          [
            ['Dài (dọc theo dãy)', 'plL', 'm', 0.1, 0.1],
            ['Sâu (vào kệ)', 'plW', 'm', 0.1, 0.1],
            ['Cao (kể cả hàng)', 'plH', 'm', 0.1, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#9aa0a8] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2 py-1 text-right text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#8b9098]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Thông số kệ & lối đi */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2">
        <div className="text-xs font-medium text-[#ff7a29]">Thông số kệ &amp; lối đi</div>
        {(
          [
            ['Lối đi xe nâng', 'aisle', 'm', 0, 0.1],
            ['Khe hở giữa tầng', 'lvlGap', 'm', 0, 0.05],
            ['Cách trần', 'topGap', 'm', 0, 0.1],
            ['Cách tường', 'wallGap', 'm', 0, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#9aa0a8] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2 py-1 text-right text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#8b9098]">{unit}</span>
          </div>
        ))}
      </section>

      {/* Tải trọng mỗi pallet */}
      <section className="pt-4 border-t border-[#2a2f36] space-y-2">
        <div className="text-xs font-medium text-[#ff7a29]">Tải trọng mỗi pallet</div>
        {(
          [
            ['Khối lượng hàng', 'wgtPerPallet', 'kg', 0, 10],
            ['Thể tích hàng', 'volPerPallet', 'm³', 0, 0.1],
          ] as const
        ).map(([lbl, key, unit, min, step]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <label className="text-xs text-[#9aa0a8] flex-1">{lbl}</label>
            <input
              type="number"
              value={params[key]}
              min={min}
              step={step}
              onChange={(e) => setNumField(key, e.target.value)}
              className="w-20 bg-[#20252b] border border-[#33383e] focus:border-[#ff7a29] focus:outline-none px-2 py-1 text-right text-xs font-mono-tabular text-[#e9e7e0]"
            />
            <span className="w-5 text-[11px] font-mono-tabular text-[#8b9098]">{unit}</span>
          </div>
        ))}
      </section>
    </aside>
  );
};
