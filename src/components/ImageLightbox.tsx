import { useEffect, useState } from 'react';
import { Check, Copy, Download, Image as ImageIcon, X } from 'lucide-react';
import type { DropFileMeta } from '../types.ts';
import { formatBytes } from '../utils/format.ts';

interface ImageLightboxProps {
  file: DropFileMeta | null;
  onClose: () => void;
}

export function ImageLightbox({ file, onClose }: ImageLightboxProps) {
  const [failed, setFailed] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'fallback'>('idle');

  useEffect(() => {
    setFailed(false);
    setCopyState('idle');
  }, [file?.id]);

  useEffect(() => {
    if (!file) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = '';
    };
  }, [file, onClose]);

  if (!file) return null;

  const handleCopyImage = async () => {
    if (!('ClipboardItem' in window) || !navigator.clipboard?.write) {
      setCopyState('fallback');
      return;
    }
    try {
      const response = await fetch(file.url);
      if (!response.ok) throw new Error('Image fetch failed');
      const blob = await response.blob();

      let pngBlob = blob;
      if (blob.type !== 'image/png') {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const converted = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png')
        );
        if (!converted) throw new Error('Conversion failed');
        pngBlob = converted;
      }

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': pngBlob }),
      ]);
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 1800);
    } catch {
      setCopyState('fallback');
      window.setTimeout(() => setCopyState('idle'), 2000);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#111113]/92 backdrop-blur-sm animate-fade-in-soft"
      role="dialog"
      aria-modal="true"
      aria-label={file.originalName}
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-white/10 text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{file.originalName}</p>
          <p className="text-xs text-white/60 tabular-nums">{formatBytes(file.size)}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyImage}
            className="inline-flex items-center gap-1.5 px-3 h-9 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {copyState === 'copied' ? (
              <>
                <Check className="w-3.5 h-3.5" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                {copyState === 'fallback' ? 'Save' : 'Copy'}
              </>
            )}
          </button>
          <a
            href={file.downloadUrl}
            download={file.originalName}
            className="inline-flex items-center gap-1.5 px-3 h-9 text-xs font-medium text-[#18181b] bg-white hover:bg-neutral-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Save
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex items-center justify-center w-9 h-9 text-white/80 hover:text-white hover:bg-white/15 rounded-lg transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div
        className="flex-1 flex items-center justify-center p-4 md:p-8 overflow-auto"
        onClick={onClose}
      >
        {failed ? (
          <div
            className="flex items-center justify-center w-20 h-20 rounded-xl bg-white/10 text-white/60"
            onClick={(e) => e.stopPropagation()}
          >
            <ImageIcon className="w-7 h-7" />
          </div>
        ) : (
          <img
            src={file.url}
            alt={file.originalName}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[calc(100vh-110px)] max-w-full object-contain rounded-lg shadow-2xl select-none"
          />
        )}
      </div>
    </div>
  );
}
