import React from 'react';
import { PalletRecord, WarehouseLayout } from '../types/warehouse';
import { fmtDate, fmtVND, locLabel, palletStatus, slotIndexToRCL } from '../utils/warehouseMath';
import { Download, MapPin, X } from 'lucide-react';

interface ImageLightboxProps {
  src: string | null;
  onClose: () => void;
}

export const ImageLightboxModal: React.FC<ImageLightboxProps> = ({ src, onClose }) => {
  if (!src) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-5 right-6 text-white/80 hover:text-white cursor-pointer"
        aria-label="Đóng ảnh"
      >
        <X className="w-7 h-7" />
      </button>
      <img
        src={src}
        alt="Ảnh phóng to"
        referrerPolicy="no-referrer"
        onClick={(e) => e.stopPropagation()}
        className="max-w-[90vw] max-h-[86vh] border border-[#33383e] object-contain"
      />
    </div>
  );
};

interface PalletDetailModalProps {
  pallet: PalletRecord | null;
  layout: WarehouseLayout;
  slotAssignments: Map<string, number>;
  onClose: () => void;
  onOpenImage: (src: string) => void;
  onLocateIn3D: (palletId: string) => void;
}

export const PalletDetailModal: React.FC<PalletDetailModalProps> = ({
  pallet,
  layout,
  slotAssignments,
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
    !st.out && typeof sIdx === 'number' && layout.total > 0
      ? (() => {
          const { row, col, lvl } = slotIndexToRCL(sIdx, layout);
          return locLabel(row, col, lvl);
        })()
      : st.out
      ? 'Đã xuất kho'
      : 'Chưa xếp kệ';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#181c20] border border-[#33383e] w-full max-w-2xl max-h-[88vh] overflow-y-auto p-6 space-y-5 text-xs text-[#9aa0a8]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#2a2f36] pb-4">
          <div>
            <div className="font-mono-tabular text-xs text-[#ff7a29] font-semibold">
              {pallet.code} · {slotStr}
            </div>
            <h3 className="font-display text-2xl font-semibold text-[#e9e7e0] mt-0.5">
              {pallet.name}
            </h3>
            {pallet.parentBatch && (
              <div className="text-xs text-[#e8b84b] mt-1">
                Lô gốc: {pallet.parentBatch} (Pallet {pallet.batchIndex})
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!st.out && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLocateIn3D(pallet.id);
                }}
                className="bg-[#ff7a29] hover:bg-[#ff8f47] text-[#111417] font-semibold px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" />
                Định vị 3D
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="text-[#8b9098] hover:text-white p-1 cursor-pointer"
              aria-label="Đóng"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#121518] border border-[#2a2f36] p-3.5">
          <div>
            <div className="text-[11px] text-[#8b9098]">Số lượng</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#e9e7e0] mt-0.5">
              {pallet.qty} {pallet.unit}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#8b9098]">Khối lượng</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#e9e7e0] mt-0.5">
              {weight.toLocaleString('vi-VN')} kg
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#8b9098]">Đơn giá</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#e9e7e0] mt-0.5">
              {fmtVND(pallet.price)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#8b9098]">Thành tiền</div>
            <div className="font-mono-tabular text-sm font-semibold text-[#ff7a29] mt-0.5">
              {fmtVND(amount)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#ff7a29]">Định danh Lô (WMS) &amp; Thời gian</div>
            <div>
              Mã LPN:{' '}
              <b className="text-[#ff7a29] font-mono-tabular">{pallet.lpnCode || '—'}</b>
            </div>
            <div>
              Mã lô (Lot):{' '}
              <b className="text-[#e9e7e0] font-mono-tabular">{pallet.lotNumber || '—'}</b>
              {pallet.supplierLot ? ` (NCC: ${pallet.supplierLot})` : ''}
            </div>
            <div>
              Nhóm SP / Phân nhóm ABC:{' '}
              <b className="text-[#e9e7e0] font-mono-tabular">
                {pallet.productGroup || '—'} ·{' '}
                <span
                  className={
                    pallet.abcClass === 'A'
                      ? 'text-[#ff7a29]'
                      : pallet.abcClass === 'B'
                      ? 'text-[#4d8fb5]'
                      : 'text-[#9aa0a8]'
                  }
                >
                  {pallet.abcClass ? `Nhóm ${pallet.abcClass}` : 'Tự động (80/20)'}
                </span>
              </b>
            </div>
            <div>
              Kiểm soát QC:{' '}
              <b
                className={
                  st.effectiveQc === 'locked'
                    ? 'text-[#e07a7a]'
                    : st.effectiveQc === 'quarantine'
                    ? 'text-[#ff7a29]'
                    : 'text-[#7fae7a]'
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
              Ngày SX / Vào / Hạn SD:{' '}
              <b className="text-[#e9e7e0] font-mono-tabular">
                {fmtDate(pallet.mfgDate)} · {fmtDate(pallet.dateIn)} · {fmtDate(pallet.expiry)}
              </b>
            </div>
            <div>
              Ngày ra: <b className="text-[#e9e7e0] font-mono-tabular">{fmtDate(pallet.dateOut)}</b>
            </div>
            <div>
              Ghi chú: <b className="text-[#e9e7e0] font-normal">{pallet.note || '—'}</b>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#ff7a29]">Thông tin giao nhận</div>
            <div>
              Người giao / nhận:{' '}
              <b className="text-[#e9e7e0]">
                {pallet.delivererName || '—'} / {pallet.receiverName || '—'}
              </b>
            </div>
            <div>
              Biển số xe:{' '}
              <b className="text-[#e9e7e0] font-mono-tabular">{pallet.truckPlate || '—'}</b>
            </div>
            <div>
              Đơn vị vận chuyển: <b className="text-[#e9e7e0]">{pallet.company || '—'}</b>
            </div>
            <div>
              Chứng từ ASN / CCCD:{' '}
              <b className="text-[#e9e7e0] font-mono-tabular">
                {pallet.asnCode || '—'} / {pallet.cccd || '—'}
              </b>
            </div>
          </div>
        </div>

        {/* Lịch sử luân chuyển WMS (Movement History) */}
        <div className="pt-4 border-t border-[#2a2f36] space-y-2">
          <div className="text-xs font-medium text-[#ff7a29]">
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
                    className="bg-[#121518] border border-[#2a2f36] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <span className="font-mono-tabular text-[#ff7a29] font-semibold">
                        {mv.action}
                      </span>{' '}
                      · <span className="text-[#e9e7e0]">{mv.fromLoc} → {mv.toLoc}</span>
                      {mv.note && <span className="text-[#8b9098]"> · {mv.note}</span>}
                    </div>
                    <div className="font-mono-tabular text-[#8b9098]">
                      {mv.time} · {mv.actor}
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div className="text-[#8b9098]">Chưa ghi nhận nhật ký thao tác PDA/xe nâng.</div>
          )}
        </div>

        <div className="pt-4 border-t border-[#2a2f36] space-y-2">
          <div className="text-xs font-medium text-[#ff7a29]">Chứng từ kèm theo</div>
          {pallet.docTypes && pallet.docTypes.length > 0 ? (
            <div className="space-y-2">
              {pallet.docTypes.map((docName) => {
                const files = pallet.docFiles?.[docName] || [];
                return (
                  <div
                    key={docName}
                    className="flex flex-wrap items-center justify-between gap-2 bg-[#121518] border border-[#2a2f36] px-3 py-2"
                  >
                    <span className="text-[#e9e7e0] font-medium">{docName}</span>
                    {files.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {files.map((f, idx) => (
                          <a
                            key={idx}
                            href={f.dataUrl}
                            download={f.name}
                            className="inline-flex items-center gap-1 text-[11px] text-[#ff7a29] hover:underline font-mono-tabular"
                          >
                            <Download className="w-3 h-3" />
                            {f.name}
                          </a>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11px] text-[#8b9098]">Đã đánh dấu (không tệp)</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-[#8b9098]">Chưa đính kèm chứng từ.</div>
          )}
          {pallet.docOther && (
            <div>
              Giấy tờ khác: <b className="text-[#e9e7e0]">{pallet.docOther}</b>
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-[#2a2f36] space-y-2">
          <div className="text-xs font-medium text-[#ff7a29]">Ảnh seal / hiện trạng pallet</div>
          {pallet.sealPhotos && pallet.sealPhotos.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {pallet.sealPhotos.map((ph, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onOpenImage(ph.dataUrl)}
                  className="border border-[#33383e] hover:border-[#ff7a29] cursor-pointer"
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
            <div className="text-[#8b9098]">Chưa có ảnh seal.</div>
          )}
        </div>
      </div>
    </div>
  );
};
