import React, { useMemo, useState } from 'react';
import {
  CycleCountTask,
  PalletRecord,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  DEFAULT_PARAMS,
  computeLayout,
  locLabel,
  nowLocalISO,
  palletStatus,
  resolveSlotAssignments,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import { ClipboardCheck, Lock } from 'lucide-react';

interface CycleCountTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  cycleCounts: CycleCountTask[];
  onAddCycleCount: (task: CycleCountTask) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  layout?: WarehouseLayout;
  slotAssignments?: Map<string, number>;
}

export const CycleCountTab: React.FC<CycleCountTabProps> = ({
  zoneId,
  pallets,
  cycleCounts,
  onAddCycleCount,
  onUpdateCycleCount,
  layout,
  slotAssignments,
}) => {
  const [ccPalletId, setCcPalletId] = useState<string>('');
  const [ccAuditor, setCcAuditor] = useState('Phạm Văn Minh');
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>({});

  const effLayout = useMemo(
    () => layout ?? computeLayout(DEFAULT_PARAMS),
    [layout]
  );
  const effSlotAssignments = useMemo(
    () => slotAssignments ?? resolveSlotAssignments(pallets, effLayout.total),
    [slotAssignments, pallets, effLayout.total]
  );

  const inStockPallets = pallets.filter(
    (p) => !palletStatus(p).out && !p.staged && p.putAwayVerified !== false
  );

  const handleCreateCycleCount = () => {
    const target = inStockPallets.find((p) => p.id === ccPalletId) || inStockPallets[0];
    if (!target) return;
    const sIdx = effSlotAssignments.get(target.id);
    const locStr =
      typeof sIdx === 'number' && effLayout.total > 0
        ? (() => {
            const { row, col, lvl } = slotIndexToRCL(sIdx, effLayout);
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

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
          Kiểm kê luân phiên (Cycle Count)
        </h2>
        <p className="text-xs text-[#64748b] mt-1">
          Kiểm đếm mù định kỳ (Blind Count) — nhân viên không nhìn thấy số tồn sổ sách trên PDA khi nhập số đếm thực tế.
        </p>
      </div>

      <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0f766e]">
              Kiểm kê luân phiên định kỳ (Blind Count — Kiểm đếm mù)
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
    </div>
  );
};
