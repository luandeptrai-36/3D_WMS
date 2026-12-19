import React, { useMemo } from 'react';
import { Download } from 'lucide-react';
import {
  buildGs1128Payload,
  encodeGs1128,
  Gs1Payload,
} from '../utils/gs1Barcode';

interface Gs1BarcodeSvgProps {
  skuCode?: string;
  categoryCode?: string;
  lotNumber?: string;
  expiryDate?: string;
  itemName?: string;
  /** Optional explicit pre-built payload */
  payload?: Gs1Payload;
  compact?: boolean;
  showBreakdown?: boolean;
  showDownload?: boolean;
}

export const Gs1BarcodeSvg: React.FC<Gs1BarcodeSvgProps> = ({
  skuCode,
  categoryCode,
  lotNumber,
  expiryDate,
  itemName,
  payload: explicitPayload,
  compact = false,
  showBreakdown = false,
  showDownload = false,
}) => {
  const payload = useMemo(
    () =>
      explicitPayload ||
      buildGs1128Payload({
        skuCode,
        categoryCode,
        lotNumber,
        expiryDate,
        itemName,
      }),
    [explicitPayload, skuCode, categoryCode, lotNumber, expiryDate, itemName]
  );

  const encoded = useMemo(
    () => encodeGs1128(payload.segments),
    [payload.segments]
  );

  const barHeight = compact ? 36 : 52;
  const svgHeight = compact ? 42 : 60;

  const handleDownloadSvg = () => {
    const rects = encoded.bars
      .map(
        (b) =>
          `<rect x="${b.x}" y="4" width="${b.w}" height="${barHeight}" fill="#0f172a" />`
      )
      .join('');
    const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${encoded.totalModules} ${
      svgHeight + 18
    }" width="${Math.max(320, encoded.totalModules * 2)}" height="120">
      <rect width="100%" height="100%" fill="#ffffff" />
      ${rects}
      <text x="${encoded.totalModules / 2}" y="${
      barHeight + 16
    }" text-anchor="middle" font-family="monospace" font-size="9" fill="#0f172a">${
      payload.hri
    }</text>
    </svg>`;
    const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gs1-128_${skuCode || 'barcode'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-1.5">
      <div className="bg-white border border-[#dbe3ec] rounded-md p-2 inline-block max-w-full">
        <svg
          viewBox={`0 0 ${encoded.totalModules} ${svgHeight}`}
          className={compact ? 'h-9 w-full max-w-[240px]' : 'h-14 w-full max-w-[360px]'}
          preserveAspectRatio="none"
          aria-label={`GS1-128 ${payload.hri}`}
        >
          <rect width={encoded.totalModules} height={svgHeight} fill="#ffffff" />
          {encoded.bars.map((b, idx) => (
            <rect
              key={idx}
              x={b.x}
              y={4}
              width={b.w}
              height={barHeight}
              fill="#0f172a"
            />
          ))}
        </svg>
        <div
          className={`font-mono-tabular text-[#0f172a] text-center break-all leading-tight mt-1 ${
            compact ? 'text-[10px]' : 'text-[11px] font-medium'
          }`}
        >
          {payload.hri}
        </div>
      </div>

      {showBreakdown && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono-tabular">
          {payload.segments.map((seg) => (
            <span
              key={seg.ai}
              className="bg-[#f1f5f9] border border-[#cbd5e1] rounded px-1.5 py-0.5 text-[#334155]"
              title={seg.title}
            >
              <b className="text-[#0f766e]">({seg.ai})</b> {seg.value}
            </span>
          ))}
          <span className="text-[#64748b] ml-1">
            FNC1 · Mod103={encoded.checksum}
          </span>
        </div>
      )}

      {showDownload && (
        <div>
          <button
            type="button"
            onClick={handleDownloadSvg}
            className="inline-flex items-center gap-1 text-[11px] text-[#0f766e] hover:underline font-medium cursor-pointer"
          >
            <Download className="w-3 h-3" />
            Tải tem GS1-128 (.svg)
          </button>
        </div>
      )}
    </div>
  );
};
