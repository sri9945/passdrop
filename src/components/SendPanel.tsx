import { useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Paperclip,
  RefreshCw,
  X,
} from 'lucide-react';
import type { PasswordAvailability, RetrievedDrop, StoredDropSummary } from '../types.ts';
import {
  copyTextToClipboard,
  formatBytes,
  formatDropSummaryParts,
  generateReadablePassword,
  getFileExtensionLabel,
} from '../utils/format.ts';

const MAX_FILES = 10;
const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const MAX_PASSWORD_LENGTH = 120;

interface AttachedItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface SendPanelProps {
  onOpenRetrieved: (drop: RetrievedDrop) => void;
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

export function SendPanel({ onOpenRetrieved }: SendPanelProps) {
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [useMonoEditor, setUseMonoEditor] = useState(true);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(true);
  const [attachments, setAttachments] = useState<AttachedItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [availability, setAvailability] = useState<PasswordAvailability>({ state: 'idle' });
  const [savedReceipt, setSavedReceipt] = useState<{
    summary: StoredDropSummary;
    password: string;
    content: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<'password' | 'share' | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const trimmed = password.trim();
    if (!trimmed) {
      setAvailability({ state: 'idle' });
      return;
    }
    if (trimmed.length > MAX_PASSWORD_LENGTH) {
      setAvailability({
        state: 'error',
        message: `Max ${MAX_PASSWORD_LENGTH} characters`,
      });
      return;
    }

    const controller = new AbortController();
    setAvailability({ state: 'checking' });

    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/drops/check?password=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          setAvailability({ state: 'idle' });
          return;
        }
        const data = (await res.json()) as { available?: boolean };
        if (data.available === false) {
          setAvailability({
            state: 'taken',
            message: 'Already exists',
          });
        } else if (data.available === true) {
          setAvailability({
            state: 'available',
            message: 'Available',
          });
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setAvailability({ state: 'idle' });
        }
      }
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [password]);

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    setAttachmentError(null);
    setSubmitError(null);

    setAttachments((prev) => {
      const next = [...prev];
      const errors: string[] = [];

      for (const file of incoming) {
        if (next.length >= MAX_FILES) {
          errors.push(`Max ${MAX_FILES} files`);
          break;
        }
        if (file.size > MAX_FILE_SIZE_BYTES) {
          errors.push(`${file.name} exceeds 25 MB`);
          continue;
        }
        const isSafeImage =
          file.type === 'image/png' ||
          file.type === 'image/jpeg' ||
          file.type === 'image/webp' ||
          file.type === 'image/gif';
        const previewUrl = isSafeImage ? URL.createObjectURL(file) : null;
        if (previewUrl) previewUrlsRef.current.add(previewUrl);
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
          file,
          previewUrl,
        });
      }

      if (errors.length > 0) {
        setAttachmentError(errors[0]);
      }

      return next;
    });
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
    setAttachmentError(null);
  };

  const clearAllAttachments = () => {
    setAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          previewUrlsRef.current.delete(item.previewUrl);
        }
      }
      return [];
    });
    setAttachmentError(null);
  };

  const handleClipboardPaste = (e: ClipboardEvent<HTMLElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file') {
        const raw = item.getAsFile();
        if (raw) {
          let namedFile = raw;
          if (!raw.name || raw.name === 'image.png') {
            const ext = raw.type.startsWith('image/')
              ? raw.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
              : 'bin';
            const stamp = attachments.length + pastedFiles.length + 1;
            namedFile = new File([raw], `image-${stamp}.${ext}`, {
              type: raw.type || 'application/octet-stream',
            });
          }
          pastedFiles.push(namedFile);
        }
      }
    }

    if (pastedFiles.length > 0) {
      addFiles(pastedFiles);
    }
  };

  const handleDrop = (e: DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      addFiles(files);
    }
  };

  const handleGeneratePassword = () => {
    setPassword(generateReadablePassword());
    setSubmitError(null);
    setShowPassword(true);
    passwordInputRef.current?.focus();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const trimmedPassword = password.trim();
    if (!trimmedPassword) {
      setSubmitError('Enter a password');
      passwordInputRef.current?.focus();
      return;
    }

    if (availability.state === 'taken') {
      setSubmitError('Already exists — choose another');
      passwordInputRef.current?.focus();
      passwordInputRef.current?.select();
      return;
    }

    if (content.trim().length === 0 && attachments.length === 0) {
      setSubmitError('Add text or a file');
      return;
    }

    const formData = new FormData();
    formData.append('password', trimmedPassword);
    if (label.trim()) formData.append('label', label.trim());
    formData.append('content', content);
    for (const item of attachments) {
      formData.append('files', item.file, item.file.name);
    }

    setIsSubmitting(true);
    try {
      const response = await fetch('/api/drops', {
        method: 'POST',
        body: formData,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      } & Partial<StoredDropSummary>;

      if (response.status === 409 || payload.code === 'PASSWORD_EXISTS') {
        setAvailability({ state: 'taken', message: 'Already exists' });
        setSubmitError('Already exists — choose another');
        passwordInputRef.current?.focus();
        passwordInputRef.current?.select();
        return;
      }

      if (!response.ok || !payload.id || !payload.accessToken) {
        setSubmitError(payload.error || 'Failed to save');
        return;
      }

      setSavedReceipt({
        summary: {
          id: payload.id,
          label: payload.label || '',
          createdAt: payload.createdAt || new Date().toISOString(),
          textBytes: payload.textBytes || 0,
          fileCount: payload.fileCount || 0,
          totalBytes: payload.totalBytes || 0,
          accessToken: payload.accessToken,
          files: Array.isArray(payload.files) ? payload.files : [],
        },
        password: trimmedPassword,
        content,
      });
    } catch {
      setSubmitError('Network error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForNewDrop = () => {
    setSavedReceipt(null);
    setLabel('');
    setContent('');
    setPassword('');
    setAvailability({ state: 'idle' });
    setSubmitError(null);
    setAttachmentError(null);
    setCopiedKey(null);
    clearAllAttachments();
  };

  const handleCopyPassword = async () => {
    if (!savedReceipt) return;
    const ok = await copyTextToClipboard(savedReceipt.password);
    if (ok) {
      setCopiedKey('password');
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const handleCopyShare = async () => {
    if (!savedReceipt) return;
    const ok = await copyTextToClipboard(
      `${window.location.origin}\n${savedReceipt.password}`
    );
    if (ok) {
      setCopiedKey('share');
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const handleViewSavedDrop = () => {
    if (!savedReceipt) return;
    onOpenRetrieved({
      id: savedReceipt.summary.id,
      label: savedReceipt.summary.label,
      content: savedReceipt.content,
      createdAt: savedReceipt.summary.createdAt,
      textBytes: savedReceipt.summary.textBytes,
      totalBytes: savedReceipt.summary.totalBytes,
      accessToken: savedReceipt.summary.accessToken,
      files: savedReceipt.summary.files,
    });
  };

  if (savedReceipt) {
    const summaryParts = formatDropSummaryParts(
      savedReceipt.summary.textBytes,
      savedReceipt.summary.fileCount,
      savedReceipt.summary.totalBytes
    );
    return (
      <div className="px-6 py-12 sm:px-10 sm:py-16 animate-fade-in-soft">
        <div className="max-w-md mx-auto text-center">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#f0fdfa] text-[#0f766e] mb-4">
            <Check className="w-5 h-5" strokeWidth={2.4} />
          </div>

          <h2 className="font-display text-2xl font-semibold tracking-tight text-[#18181b]">
            {savedReceipt.summary.label || 'Saved'}
          </h2>

          <div className="mt-1.5 flex items-center justify-center gap-2 text-xs text-[#6e6e68] tabular-nums">
            {summaryParts.map((part, idx) => (
              <span key={part} className="inline-flex items-center gap-2">
                {idx > 0 && <span aria-hidden="true">·</span>}
                <span>{part}</span>
              </span>
            ))}
          </div>

          <div className="mt-7 flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-[#f5f5f2] border border-[#e3e3de]">
            <code className="font-mono-tabular text-base sm:text-lg font-medium text-[#18181b] truncate select-all">
              {savedReceipt.password}
            </code>
            <button
              type="button"
              onClick={handleCopyPassword}
              className="inline-flex items-center gap-1.5 px-3.5 h-9 text-xs font-medium text-white bg-[#1d4ed8] hover:bg-[#1e40af] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {copiedKey === 'password' ? (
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

          <div className="mt-6 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleCopyShare}
              className="px-4 h-10 text-sm font-medium text-[#18181b] bg-white hover:bg-[#f5f5f2] border border-[#dcdcD5] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {copiedKey === 'share' ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              onClick={handleViewSavedDrop}
              className="inline-flex items-center gap-1.5 px-4 h-10 text-sm font-medium text-[#1d4ed8] hover:bg-[#eff4ff] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Open
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={resetForNewDrop}
              className="px-4 h-10 text-sm font-medium text-[#6e6e68] hover:text-[#18181b] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              New
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      onPaste={handleClipboardPaste}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDrop={handleDrop}
      className={`relative animate-fade-in-soft transition-colors ${
        isDragging ? 'bg-[#eff4ff]/40' : ''
      }`}
      noValidate
    >
      {/* Clean Composer Top Bar */}
      <div className="px-5 sm:px-7 pt-5 pb-3 flex items-center gap-4 border-b border-[#eeeee9]">
        <input
          id="drop-label"
          type="text"
          value={label}
          maxLength={120}
          aria-label="Title"
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Title"
          className="flex-1 min-w-0 h-9 bg-transparent text-base font-medium text-[#18181b] placeholder:text-[#9a9a92] focus:outline-none"
        />

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center p-0.5 bg-[#f1f1ed] rounded-lg">
            <button
              type="button"
              onClick={() => setUseMonoEditor(true)}
              className={`px-2.5 h-7 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                useMonoEditor
                  ? 'bg-white text-[#18181b] shadow-sm'
                  : 'text-[#6e6e68] hover:text-[#18181b]'
              }`}
            >
              Code
            </button>
            <button
              type="button"
              onClick={() => setUseMonoEditor(false)}
              className={`px-2.5 h-7 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                !useMonoEditor
                  ? 'bg-white text-[#18181b] shadow-sm'
                  : 'text-[#6e6e68] hover:text-[#18181b]'
              }`}
            >
              Text
            </button>
          </div>

          {(content || label || attachments.length > 0) && (
            <button
              type="button"
              onClick={resetForNewDrop}
              aria-label="Clear"
              title="Clear"
              className="inline-flex items-center justify-center w-8 h-8 text-[#6e6e68] hover:text-[#b91c1c] hover:bg-[#fef2f2] rounded-lg transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Borderless Text Canvas */}
      <div className="px-5 sm:px-7 pt-4 pb-3">
        <textarea
          id="drop-content"
          rows={11}
          value={content}
          aria-label="Content"
          onChange={(e) => {
            setContent(e.target.value);
            if (submitError) setSubmitError(null);
          }}
          placeholder="Paste text, code, or image..."
          className={`w-full bg-transparent text-[#18181b] placeholder:text-[#9a9a92] resize-y min-h-[260px] leading-relaxed focus:outline-none ${
            useMonoEditor ? 'font-mono text-[13.5px]' : 'font-sans text-[15px]'
          }`}
        />

        {/* Attachments Strip */}
        {(attachments.length > 0 || attachmentError || isDragging) && (
          <div className="pt-3 pb-2 space-y-2">
            {isDragging && (
              <div className="py-4 px-4 rounded-xl border border-dashed border-[#1d4ed8] bg-[#eff4ff] text-center text-sm font-medium text-[#1d4ed8]">
                Drop to attach
              </div>
            )}

            {attachmentError && (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b91c1c]" role="alert">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {attachmentError}
              </p>
            )}

            {attachments.length > 0 && (
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {attachments.map((item) => {
                  const Icon = getFileIcon(item.file.type, item.file.name);
                  const ext = getFileExtensionLabel(item.file.name, item.file.type);
                  return (
                    <li
                      key={item.id}
                      className="flex items-center gap-3 p-2 pr-2.5 rounded-xl bg-[#f7f7f4] border border-[#e7e7e2]"
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.file.name}
                          className="w-10 h-10 rounded-lg object-cover border border-[#e3e3de] shrink-0 bg-white"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-white border border-[#e3e3de] flex items-center justify-center text-[#5c5c57] shrink-0">
                          <Icon className="w-4 h-4" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-[#18181b] truncate" title={item.file.name}>
                          {item.file.name}
                        </p>
                        <p className="text-[11px] text-[#6e6e68] tabular-nums">
                          {ext} · {formatBytes(item.file.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAttachment(item.id)}
                        aria-label={`Remove ${item.file.name}`}
                        className="inline-flex items-center justify-center w-7 h-7 text-[#6e6e68] hover:text-[#b91c1c] hover:bg-[#fef2f2] rounded-md transition-colors shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Tactile Bottom Action Dock */}
      <div className="px-5 sm:px-7 py-4 bg-[#fafaf8] border-t border-[#e9e9e4] flex flex-col gap-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          {/* Attach button */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 px-3.5 h-11 text-sm font-medium text-[#3f3f3a] bg-white hover:bg-[#f2f2ee] border border-[#dcdcd5] rounded-xl transition-colors whitespace-nowrap shrink-0"
          >
            <Paperclip className="w-4 h-4 text-[#6e6e68]" />
            Attach
            {attachments.length > 0 && (
              <span className="font-mono-tabular text-xs text-[#6e6e68]">
                {attachments.length}
              </span>
            )}
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            onChange={(e) => {
              const chosen = Array.from(e.target.files || []);
              addFiles(chosen);
              e.target.value = '';
            }}
          />

          {/* Password input */}
          <div className="relative flex-1 min-w-0">
            <KeyRound
              className="w-4 h-4 text-[#8c8c84] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={passwordInputRef}
              id="drop-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              maxLength={MAX_PASSWORD_LENGTH}
              autoComplete="off"
              spellCheck={false}
              aria-label="Password"
              aria-invalid={availability.state === 'taken'}
              aria-describedby="password-status"
              onChange={(e) => {
                setPassword(e.target.value);
                if (submitError) setSubmitError(null);
              }}
              placeholder="Password"
              className={`w-full h-11 pl-10 pr-20 text-sm font-mono bg-white text-[#18181b] placeholder:text-[#9a9a92] placeholder:font-sans rounded-xl border transition-colors ${
                availability.state === 'taken'
                  ? 'border-[#b91c1c] focus:border-[#b91c1c] bg-[#fef2f2]/40'
                  : availability.state === 'available'
                    ? 'border-[#0f766e] focus:border-[#0f766e]'
                    : 'border-[#dcdcd5] focus:border-[#1d4ed8]'
              }`}
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
              <button
                type="button"
                onClick={handleGeneratePassword}
                aria-label="Generate password"
                title="Generate"
                className="inline-flex items-center justify-center w-8 h-8 text-[#6e6e68] hover:text-[#1d4ed8] hover:bg-[#eff4ff] rounded-lg transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="inline-flex items-center justify-center w-8 h-8 text-[#6e6e68] hover:text-[#18181b] hover:bg-[#f2f2ee] rounded-lg transition-colors"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Submit */}
          <button
            type="submit"
            disabled={isSubmitting || availability.state === 'taken'}
            className="h-11 px-6 inline-flex items-center justify-center gap-2 text-sm font-medium text-white bg-[#1d4ed8] hover:bg-[#1e40af] disabled:bg-[#a1a1aa] disabled:cursor-not-allowed rounded-xl transition-colors whitespace-nowrap shrink-0"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                Send
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </div>

        {(availability.state !== 'idle' || submitError) && (
          <div
            id="password-status"
            aria-live="polite"
            className="flex items-center justify-end gap-3 text-xs min-h-[18px]"
          >
            {availability.state === 'checking' && (
              <span className="inline-flex items-center gap-1.5 text-[#6e6e68]">
                <Loader2 className="w-3 h-3 animate-spin" />
              </span>
            )}
            {availability.state === 'available' && !submitError && (
              <span className="inline-flex items-center gap-1 font-medium text-[#0f766e]">
                <Check className="w-3.5 h-3.5" />
                {availability.message}
              </span>
            )}
            {(availability.state === 'taken' || availability.state === 'error') && (
              <span className="inline-flex items-center gap-1 font-medium text-[#b91c1c]" role="alert">
                <AlertCircle className="w-3.5 h-3.5" />
                {availability.message}
              </span>
            )}
            {submitError && availability.state !== 'taken' && (
              <span className="inline-flex items-center gap-1 font-medium text-[#b91c1c]" role="alert">
                <AlertCircle className="w-3.5 h-3.5" />
                {submitError}
              </span>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
