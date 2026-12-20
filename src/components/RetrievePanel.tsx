import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Maximize2,
  Trash2,
} from 'lucide-react';
import type { DropFileMeta, RetrievedDrop } from '../types.ts';
import {
  copyTextToClipboard,
  formatBytes,
  formatTimestamp,
  getFileExtensionLabel,
} from '../utils/format.ts';

interface RetrievePanelProps {
  activeDrop: RetrievedDrop | null;
  onSetActiveDrop: (drop: RetrievedDrop | null) => void;
  onPreviewImage: (file: DropFileMeta) => void;
}

function getFileIcon(mimeType: string, name: string) {
  const lower = name.toLowerCase();
  if (mimeType.startsWith('image/')) return ImageIcon;
  if (
    mimeType.includes('zip') ||
    mimeType.includes('compressed') ||
    /\.(zip|tar|gz|rar|7z)$/.test(lower)
  ) {
    return FileArchive;
  }
  if (
    mimeType.startsWith('text/') ||
    mimeType.includes('json') ||
    mimeType.includes('javascript') ||
    /\.(ts|tsx|js|jsx|py|php|html|css|json|xml|sql|sh|md|csv|yml|yaml)$/.test(lower)
  ) {
    return FileCode2;
  }
  if (mimeType === 'application/pdf' || /\.(pdf|doc|docx|txt|rtf)$/.test(lower)) {
    return FileText;
  }
  return FileIcon;
}

function ImageTile({
  file,
  onOpen,
}: {
  file: DropFileMeta;
  onOpen: (file: DropFileMeta) => void;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="group border border-[#e5e5e0] rounded-xl overflow-hidden bg-white">
      <button
        type="button"
        onClick={() => onOpen(file)}
        className="relative block w-full aspect-[4/3] bg-[#f4f4f0] overflow-hidden"
        aria-label={file.originalName}
      >
        {failed ? (
          <div className="w-full h-full flex items-center justify-center text-[#8c8c84]">
            <ImageIcon className="w-6 h-6" />
          </div>
        ) : (
          <img
            src={file.url}
            alt={file.originalName}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        )}
        <span className="absolute right-2.5 bottom-2.5 inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#18181b]/70 text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity">
          <Maximize2 className="w-3.5 h-3.5" />
        </span>
      </button>

      <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-[#eeeee9]">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[#18181b] truncate" title={file.originalName}>
            {file.originalName}
          </p>
          <p className="text-[11px] text-[#6e6e68] tabular-nums">
            {formatBytes(file.size)}
          </p>
        </div>
        <a
          href={file.downloadUrl}
          download={file.originalName}
          aria-label={`Download ${file.originalName}`}
          className="inline-flex items-center justify-center w-8 h-8 text-[#3f3f3a] hover:text-[#18181b] hover:bg-[#f2f2ee] rounded-lg transition-colors shrink-0"
        >
          <Download className="w-4 h-4" />
        </a>
      </div>
    </div>
  );
}

export function RetrievePanel({
  activeDrop,
  onSetActiveDrop,
  onPreviewImage,
}: RetrievePanelProps) {
  const [lookupPassword, setLookupPassword] = useState('');
  const [showPassword, setShowPassword] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [textCopied, setTextCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletedNotice, setDeletedNotice] = useState(false);

  const handleRetrieve = async (e: FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setDeletedNotice(false);

    const trimmed = lookupPassword.trim();
    if (!trimmed) {
      setLookupError('Enter a password');
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch('/api/drops/retrieve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: trimmed }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      } & Partial<RetrievedDrop>;

      if (!response.ok || !data.id || !data.accessToken) {
        setLookupError('Not found');
        return;
      }

      onSetActiveDrop({
        id: data.id,
        label: data.label || '',
        content: typeof data.content === 'string' ? data.content : '',
        createdAt: data.createdAt || new Date().toISOString(),
        textBytes: data.textBytes || 0,
        totalBytes: data.totalBytes || 0,
        accessToken: data.accessToken,
        files: Array.isArray(data.files) ? data.files : [],
      });
      setConfirmDelete(false);
      setDeleteError(null);
    } catch {
      setLookupError('Network error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopyContent = async () => {
    if (!activeDrop?.content) return;
    const ok = await copyTextToClipboard(activeDrop.content);
    if (ok) {
      setTextCopied(true);
      window.setTimeout(() => setTextCopied(false), 1800);
    }
  };

  const handleDeleteDrop = async () => {
    if (!activeDrop) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/drops/${encodeURIComponent(activeDrop.id)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${activeDrop.accessToken}`,
        },
      });
      if (!res.ok) {
        setDeleteError('Delete failed');
        return;
      }
      onSetActiveDrop(null);
      setLookupPassword('');
      setConfirmDelete(false);
      setDeletedNotice(true);
    } catch {
      setDeleteError('Network error');
    } finally {
      setIsDeleting(false);
    }
  };

  if (activeDrop) {
    const images = activeDrop.files.filter((f) => f.isPreviewableImage);
    const otherFiles = activeDrop.files.filter((f) => !f.isPreviewableImage);

    return (
      <div className="animate-fade-in-soft">
        {/* Top Bar */}
        <div className="px-5 sm:px-7 py-4 border-b border-[#eeeee9] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                onSetActiveDrop(null);
                setConfirmDelete(false);
                setDeleteError(null);
              }}
              aria-label="Back"
              className="inline-flex items-center justify-center w-9 h-9 -ml-1.5 text-[#5c5c57] hover:text-[#18181b] hover:bg-[#f2f2ee] rounded-lg transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              {activeDrop.label && (
                <h2 className="font-display text-lg font-semibold tracking-tight text-[#18181b] truncate">
                  {activeDrop.label}
                </h2>
              )}
              <p className="text-xs text-[#6e6e68] tabular-nums">
                {formatTimestamp(activeDrop.createdAt)} · {formatBytes(activeDrop.totalBytes)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleDeleteDrop}
                  className="px-3 h-8 text-xs font-medium text-white bg-[#b91c1c] hover:bg-[#991b1b] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Delete'}
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 h-8 text-xs font-medium text-[#6e6e68] hover:text-[#18181b] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                aria-label="Delete"
                title="Delete"
                className="inline-flex items-center justify-center w-9 h-9 text-[#6e6e68] hover:text-[#b91c1c] hover:bg-[#fef2f2] rounded-lg transition-colors shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="p-5 sm:p-7 space-y-6">
          {deleteError && (
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b91c1c]" role="alert">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {deleteError}
            </p>
          )}

          {/* Text */}
          {activeDrop.content.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setWrapLines((prev) => !prev)}
                  className="px-2.5 h-8 text-xs font-medium text-[#6e6e68] hover:text-[#18181b] hover:bg-[#f2f2ee] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {wrapLines ? 'No wrap' : 'Wrap'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyContent}
                  className="inline-flex items-center gap-1.5 px-3.5 h-8 text-xs font-medium text-white bg-[#1d4ed8] hover:bg-[#1e40af] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {textCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>

              <pre
                className={`p-4 sm:p-5 rounded-xl bg-[#f7f7f4] border border-[#e7e7e2] font-mono text-[13.5px] leading-relaxed text-[#18181b] max-h-[500px] overflow-auto ${
                  wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                }`}
              >
                {activeDrop.content}
              </pre>
            </div>
          )}

          {/* Images */}
          {images.length > 0 && (
            <div
              className={`grid gap-3.5 ${
                images.length === 1
                  ? 'grid-cols-1 sm:grid-cols-2 max-w-2xl'
                  : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
              }`}
            >
              {images.map((img) => (
                <ImageTile key={img.id} file={img} onOpen={onPreviewImage} />
              ))}
            </div>
          )}

          {/* Files */}
          {otherFiles.length > 0 && (
            <ul className="divide-y divide-[#eeeee9] border border-[#e5e5e0] rounded-xl overflow-hidden bg-white">
              {otherFiles.map((file) => {
                const Icon = getFileIcon(file.mimeType, file.originalName);
                const ext = getFileExtensionLabel(file.originalName, file.mimeType);
                return (
                  <li
                    key={file.id}
                    className="flex items-center gap-3.5 px-4 py-3 hover:bg-[#fafaf8] transition-colors"
                  >
                    <div className="w-10 h-10 rounded-lg bg-[#f4f4f0] flex items-center justify-center text-[#5c5c57] shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#18181b] truncate" title={file.originalName}>
                        {file.originalName}
                      </p>
                      <p className="text-xs text-[#6e6e68] tabular-nums">
                        {ext} · {formatBytes(file.size)}
                      </p>
                    </div>
                    <a
                      href={file.downloadUrl}
                      download={file.originalName}
                      className="inline-flex items-center gap-1.5 px-3.5 h-9 text-xs font-medium text-[#18181b] bg-white hover:bg-[#f2f2ee] border border-[#dcdcd5] rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleRetrieve}
      className="px-6 py-20 sm:px-10 sm:py-28 animate-fade-in-soft"
      noValidate
    >
      <div className="max-w-md mx-auto">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <KeyRound
              className="w-4 h-4 text-[#8c8c84] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="retrieve-password"
              type={showPassword ? 'text' : 'password'}
              value={lookupPassword}
              autoComplete="off"
              spellCheck={false}
              autoFocus
              aria-label="Password"
              onChange={(e) => {
                setLookupPassword(e.target.value);
                if (lookupError) setLookupError(null);
                if (deletedNotice) setDeletedNotice(false);
              }}
              placeholder="Password"
              className={`w-full h-12 pl-10 pr-11 text-sm font-mono bg-[#fafaf8] hover:bg-white focus:bg-white text-[#18181b] placeholder:text-[#9a9a92] placeholder:font-sans rounded-xl border transition-colors ${
                lookupError
                  ? 'border-[#b91c1c] focus:border-[#b91c1c]'
                  : 'border-[#dcdcd5] focus:border-[#1d4ed8]'
              }`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-8 h-8 text-[#6e6e68] hover:text-[#18181b] rounded-lg transition-colors"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="h-12 px-6 inline-flex items-center justify-center text-sm font-medium text-white bg-[#1d4ed8] hover:bg-[#1e40af] disabled:bg-[#a1a1aa] rounded-xl transition-colors whitespace-nowrap shrink-0"
          >
            {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Open'}
          </button>
        </div>

        {(lookupError || deletedNotice) && (
          <div className="mt-3 flex items-center justify-center text-xs min-h-[18px]">
            {lookupError && (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#b91c1c]" role="alert">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {lookupError}
              </span>
            )}
            {deletedNotice && !lookupError && (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#0f766e]">
                <Check className="w-3.5 h-3.5 shrink-0" />
                Deleted
              </span>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
