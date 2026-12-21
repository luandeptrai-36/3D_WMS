import React from 'react';
import { PalletRecord, WarehouseLayout, WarehouseZoneId } from '../types/warehouse';
import { AbcAnalysisResult, fmtDate, fmtVND, locLabel, palletStatus, slotIndexToRCL } from '../utils/warehouseMath';
import { Download, MapPin, X } from 'lucide-react';
import { getCategoryLabel } from '../utils/gs1Barcode';
import { Gs1BarcodeSvg } from './Gs1BarcodeSvg';

interface ImageLightboxProps {
  src: string | null;
  onClose: () => void;
}

export const ImageLightboxModal: React.FC<ImageLightboxProps> = ({ src, onClose }) => {
  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-6"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-5 right-6 text-white/85 hover:text-white cursor-pointer"
        aria-label="Đóng ảnh"
      >
        <X className="w-7 h-7" />
      </button>
      <img
        src={src}
        alt="Ảnh phóng to"
        referrerPolicy="no-referrer"
        onClick={(e) => e.stopPropagation()}
        className="max-w-[90vw] max-h-[86vh] rounded-xl border border-white/20 object-contain shadow-2xl"
      />
    </div>
  );
};

interface PalletDetailModalProps {
  zoneId?: WarehouseZoneId;
  pallet: PalletRecord | null;
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  abcResult?: AbcAnalysisResult;
  onClose: () => void;
  onOpenImage: (src: string) => void;
  onLocateIn3D: (palletId: string) => void;
}

export const PalletDetailModal: React.FC<PalletDetailModalProps> = ({
  zoneId,
  pallet,
  layout,
  slotAssignments,
  abcResult,
  onClose,
  onOpenImage,
  onLocateIn3D,
}) => {
  if (!pallet) return null;

  const weight = (pallet.qty || 0) * (pallet.unitWeight || 0);
  const amount = (pallet.qty || 0) * (pallet.price || 0);
  const st = palletStatus(pallet);
  const sIdx = slotAssignments.get(pallet.id);
  const slotStr =
    st.out
      ? 'Đã xuất kho'
      : pallet.staged
      ? `Ở bãi xuất (chờ giao · ${pallet.staged.doCode})`
      : typeof sIdx === 'number' && layout.total > 0
      ? (() => {
          const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
          return locLabel(row, col, lvl, zoneId);
        })()
      : 'Chưa xếp kệ';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-[#dbe3ec] rounded-xl shadow-xl w-full max-w-2xl max-h-[88vh] overflow-y-auto p-6 space-y-5 text-xs text-[#475569]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#e2e8f0] pb-4">
          <div>
            <div className="font-mono-tabular text-xs text-[#0f766e] font-semibold">
              {pallet.code} · {slotStr}
            </div>
            <h3 className="font-display text-2xl font-bold text-[#0f172a] mt-0.5">
              {pallet.name}
            </h3>
            {pallet.parentBatch && (
              <div className="text-xs text-[#b45309] mt-1">
                Lô gốc: {pallet.parentBatch} (Pallet {pallet.batchIndex})
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!st.out && !pallet.staged && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLocateIn3D(pallet.id);
                }}
                className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" />
                Định vị 3D
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="text-[#64748b] hover:text-[#0f172a] p-1 cursor-pointer"
              aria-label="Đóng"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#f8fafc] border border-[#e2e8f0] rounded-lg p-3.5">
          <div>
            <div className="text-[11px] text-[#64748b]">Số lượng</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#0f172a] mt-0.5">
              {pallet.qty} {pallet.unit}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748b]">Khối lượng</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#0f172a] mt-0.5">
              {weight.toLocaleString('vi-VN')} kg
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748b]">Đơn giá</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#0f172a] mt-0.5">
              {fmtVND(pallet.price)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748b]">Thành tiền</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#0f766e] mt-0.5">
              {fmtVND(amount)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-[#0f766e]">Định danh Lô (WMS) &amp; Thời gian</div>
            <div>
              Mã SKU / Phân loại:{' '}
              <b className="text-[#0f766e] font-mono-tabular">{pallet.skuCode || '—'}</b>
              {pallet.category ? ` · ${getCategoryLabel(pallet.category)}` : ''}
            </div>
            <div>
              Mã LPN:{' '}
              <b className="text-[#0f766e] font-mono-tabular">{pallet.lpnCode || '—'}</b>
            </div>
            <div>
              Mã lô (Lot):{' '}
              <b className="text-[#0f172a] font-mono-tabular">{pallet.lotNumber || '—'}</b>
              {pallet.supplierLot ? ` (NCC: ${pallet.supplierLot})` : ''}
            </div>
            <div>
              Nhóm SP / Phân nhóm ABC:{' '}
              {(() => {
                const liveAbc = abcResult?.classMap.get(pallet.id);
                const lotVal = abcResult?.lotValueMap?.get(pallet.id);
                const lotPct = abcResult?.lotValuePctMap?.get(pallet.id);
                return (
                  <>
                    <b className="text-[#0f172a] font-mono-tabular">
                      {pallet.productGroup || '—'} ·{' '}
                      <span
                        className={
                          liveAbc === 'A'
                            ? 'text-[#0f766e]'
                            : liveAbc === 'B'
                            ? 'text-[#0284c7]'
                            : 'text-[#475569]'
                        }
                      >
                        {liveAbc ? `Nhóm ${liveAbc}` : 'Tự động (80/20)'}
                      </span>
                    </b>
                    {!st.out && typeof lotVal === 'number' && typeof lotPct === 'number' && (
                      <div className="text-[11px] font-mono-tabular text-[#475569] mt-0.5">
                        Giá trị lô: {lotVal.toLocaleString('vi-VN')} VNĐ ({lotPct.toFixed(1)}% tổng)
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
            <div>
              Kiểm soát QC:{' '}
              <b
                className={
                  st.effectiveQc === 'locked'
                    ? 'text-[#b91c1c]'
                    : st.effectiveQc === 'quarantine'
                    ? 'text-[#b45309]'
                    : 'text-[#15803d]'
                }
              >
                {st.effectiveQc === 'locked'
                  ? 'Khóa tự động (Hết hạn)'
                  : st.effectiveQc === 'quarantine'
                  ? 'Biệt trữ (Quarantine)'
                  : 'Đạt chuẩn (Available)'}
              </b>
              {pallet.qcInspector ? ` · ${pallet.qcInspector}` : ''}
            </div>
            <div>
              {pallet.expiry ? 'Ngày SX / Vào / Hạn SD:' : 'Ngày SX / Vào:'}{' '}
              <b className="text-[#0f172a] font-mono-tabular">
                {fmtDate(pallet.mfgDate)} · {fmtDate(pallet.dateIn)}
                {pallet.expiry ? ` · ${fmtDate(pallet.expiry)}` : ''}
              </b>
            </div>
            <div>
              Ngày ra: <b className="text-[#0f172a] font-mono-tabular">{fmtDate(pallet.dateOut)}</b>
            </div>
            <div>
              Ghi chú: <b className="text-[#0f172a] font-normal">{pallet.note || '—'}</b>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-[#0f766e]">Thông tin giao nhận</div>
            <div>
              Người giao / nhận:{' '}
              <b className="text-[#0f172a]">
                {pallet.delivererName || '—'} / {pallet.receiverName || '—'}
              </b>
            </div>
            <div>
              Biển số xe:{' '}
              <b className="text-[#0f172a] font-mono-tabular">{pallet.truckPlate || '—'}</b>
            </div>
            <div>
              Đơn vị vận chuyển: <b className="text-[#0f172a]">{pallet.company || '—'}</b>
            </div>
            <div>
              Chứng từ ASN / CCCD:{' '}
              <b className="text-[#0f172a] font-mono-tabular">
                {pallet.asnCode || '—'} / {pallet.cccd || '—'}
              </b>
            </div>
          </div>
        </div>

        {/* Barcode GS1-128 */}
        <div className="pt-4 border-t border-[#e2e8f0] space-y-2">
          <div className="text-xs font-semibold text-[#0f766e]">
            Tem mã vạch chuẩn GS1-128
          </div>
          <Gs1BarcodeSvg
            skuCode={pallet.skuCode || pallet.code}
            categoryCode={pallet.category}
            lotNumber={pallet.lotNumber}
            expiryDate={pallet.expiry}
            itemName={pallet.name}
            showBreakdown
            showDownload
          />
        </div>

        {/* Lịch sử luân chuyển WMS (Movement History) */}
        <div className="pt-4 border-t border-[#e2e8f0] space-y-2">
          <div className="text-xs font-semibold text-[#0f766e]">
            Nhật ký di chuyển &amp; Truy xuất lô (SOP-WMS-01)
          </div>
          {pallet.movementHistory && pallet.movementHistory.length > 0 ? (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {pallet.movementHistory
                .slice()
                .reverse()
                .map((mv) => (
                  <div
                    key={mv.id}
                    className="bg-[#f8fafc] border border-[#e2e8f0] rounded-lg px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <span className="font-mono-tabular text-[#0f766e] font-semibold">
                        {mv.action}
                      </span>{' '}
                      · <span className="text-[#0f172a]">{mv.fromLoc} → {mv.toLoc}</span>
                      {mv.note && <span className="text-[#64748b]"> · {mv.note}</span>}
                    </div>
                    <div className="font-mono-tabular text-[#64748b]">
                      {mv.time} · {mv.actor}
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div className="text-[#64748b]">Chưa ghi nhận nhật ký thao tác PDA/xe nâng.</div>
          )}
        </div>

        <div className="pt-4 border-t border-[#e2e8f0] space-y-2">
          <div className="text-xs font-semibold text-[#0f766e]">Chứng từ kèm theo</div>
          {pallet.docTypes && pallet.docTypes.length > 0 ? (
            <div className="space-y-2">
              {pallet.docTypes.map((docName) => {
                const files = pallet.docFiles?.[docName] || [];
                return (
                  <div
                    key={docName}
                    className="flex flex-wrap items-center justify-between gap-2 bg-[#f8fafc] border border-[#e2e8f0] rounded-lg px-3 py-2"
                  >
                    <span className="text-[#0f172a] font-medium">{docName}</span>
                    {files.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {files.map((f, idx) => (
                          <a
                            key={idx}
                            href={f.dataUrl}
                            download={f.name}
                            className="inline-flex items-center gap-1 text-[11px] text-[#0f766e] hover:underline font-mono-tabular"
                          >
                            <Download className="w-3 h-3" />
                            {f.name}
                          </a>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11px] text-[#64748b]">Đã đánh dấu (không tệp)</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-[#64748b]">Chưa đính kèm chứng từ.</div>
          )}
          {pallet.docOther && (
            <div>
              Giấy tờ khác: <b className="text-[#0f172a]">{pallet.docOther}</b>
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-[#e2e8f0] space-y-2">
          <div className="text-xs font-semibold text-[#0f766e]">Ảnh seal / hiện trạng pallet</div>
          {pallet.sealPhotos && pallet.sealPhotos.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {pallet.sealPhotos.map((ph, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onOpenImage(ph.dataUrl)}
                  className="border border-[#cbd5e1] hover:border-[#0f766e] rounded-lg overflow-hidden cursor-pointer"
                >
                  <img
                    src={ph.dataUrl}
                    alt={ph.name}
                    referrerPolicy="no-referrer"
                    className="w-16 h-16 object-cover"
                  />
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[#64748b]">Chưa có ảnh seal.</div>
          )}
        </div>
      </div>
    </div>
  );
};
