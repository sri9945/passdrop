export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted = unitIndex === 0 ? Math.round(value).toString() : value.toFixed(value >= 10 ? 1 : 2);
  return `${formatted} ${units[unitIndex]}`;
}

export function formatTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function getFileExtensionLabel(name: string, mimeType: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < name.length - 1) {
    const ext = name.slice(dotIdx + 1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) {
      return ext.toUpperCase();
    }
  }
  const slashIdx = mimeType.indexOf('/');
  if (slashIdx > -1) {
    const sub = mimeType.slice(slashIdx + 1).split(';')[0].trim().toUpperCase();
    if (sub && sub.length <= 8) return sub;
  }
  return 'FILE';
}

const PASS_WORDS = [
  'amber', 'arch', 'birch', 'bridge', 'brook', 'cedar', 'cloud', 'cobalt',
  'coral', 'crest', 'dawn', 'delta', 'dune', 'elm', 'field', 'flint',
  'forest', 'frost', 'glade', 'grain', 'grove', 'harbor', 'haven', 'heath',
  'hollow', 'ivory', 'jade', 'larch', 'ledge', 'linen', 'maple', 'marsh',
  'meadow', 'mist', 'moss', 'north', 'oak', 'olive', 'paper', 'peak',
  'pebble', 'pine', 'plain', 'plume', 'pond', 'quartz', 'quill', 'ridge',
  'river', 'sage', 'sand', 'scale', 'shell', 'shore', 'slate', 'spark',
  'spruce', 'stone', 'stream', 'summit', 'timber', 'trail', 'vale', 'willow',
];

export function generateReadablePassword(): string {
  const array = new Uint32Array(3);
  crypto.getRandomValues(array);
  const w1 = PASS_WORDS[array[0] % PASS_WORDS.length];
  const w2 = PASS_WORDS[array[1] % PASS_WORDS.length];
  const num = 100 + (array[2] % 900);
  return `${w1}-${w2}-${num}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function formatDropSummaryParts(textBytes: number, fileCount: number, totalBytes: number): string[] {
  const parts: string[] = [];
  if (textBytes > 0) parts.push('Text');
  if (fileCount > 0) parts.push(`${fileCount} ${fileCount === 1 ? 'file' : 'files'}`);
  parts.push(formatBytes(totalBytes));
  return parts;
}
