import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Eraser } from 'lucide-react';

export const CONTAINER_TYPES = [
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

export interface SignaturePadHandle {
  clear: () => void;
  getDataUrl: () => string | null;
  hasDrawn: () => boolean;
}

interface SignaturePadProps {
  label?: string;
}

export const SignaturePad = forwardRef<SignaturePadHandle, SignaturePadProps>(
  ({ label = 'Ký xác nhận online (Chữ ký nét mực đen)' }, ref) => {
    const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const isDrawingRef = useRef(false);
    const sigHasDrawnRef = useRef(false);

    useEffect(() => {
      const cvs = sigCanvasRef.current;
      if (!cvs) return;
      const ctx = cvs.getContext('2d');
      if (!ctx) return;

      ctx.strokeStyle = '#0f172a';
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

    useImperativeHandle(ref, () => ({
      clear: clearSignature,
      getDataUrl: () =>
        sigHasDrawnRef.current && sigCanvasRef.current
          ? sigCanvasRef.current.toDataURL('image/png')
          : null,
      hasDrawn: () => sigHasDrawnRef.current,
    }));

    return (
      <div>
        <label className="block text-[11px] text-[#64748b] mb-1.5">{label}</label>
        <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] p-3 inline-block max-w-full">
          <canvas
            ref={sigCanvasRef}
            width={460}
            height={150}
            className="bg-white border border-[#dbe3ec] cursor-crosshair touch-none max-w-full block"
          />
          <div className="flex items-center gap-3 mt-2">
            <button
              type="button"
              onClick={clearSignature}
              className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-xs px-2.5 py-1 text-[#334155] inline-flex items-center gap-1 cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" />
              Xóa chữ ký vẽ lại
            </button>
            <span className="text-[11px] text-[#64748b]">
              Dùng chuột hoặc cảm ứng ngón tay để ký
            </span>
          </div>
        </div>
      </div>
    );
  }
);

SignaturePad.displayName = 'SignaturePad';
