import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import type { DropFileMeta, RetrievedDrop, StoredDropSummary } from '../types.ts';
import { OperationType, db, handleFirestoreError } from './firebase.ts';

export const MAX_TEXT_CHARS = 500_000;
export const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB per file
export const MAX_TOTAL_DROP_BYTES = 9 * 1024 * 1024; // 9 MB total per drop
export const MAX_FILES_PER_DROP = 10;
const RAW_CHUNK_SIZE = 350_000; // ~467 KB base64 (comfortably under 1 MiB doc limit)
const MAX_CHUNKS_PER_FILE = 15;

const SAFE_INLINE_IMAGES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export class PasswordExistsError extends Error {
  constructor(message = 'Already exists') {
    super(message);
    this.name = 'PasswordExistsError';
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(byteCount: number): string {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || 'file';
  const cleaned = base.replace(/[\r\n\0"\\/:*?<>|]/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || 'file').slice(0, 180);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function formatCreatedAt(raw: unknown): string {
  if (raw instanceof Timestamp) {
    return raw.toDate().toISOString();
  }
  if (typeof raw === 'string' && raw) {
    return raw;
  }
  return new Date().toISOString();
}

export async function checkPasswordAvailable(
  password: string,
  _signal?: AbortSignal
): Promise<boolean> {
  const keyHash = await sha256Hex(password);
  const dropPath = `drops/${keyHash}`;
  try {
    const snap = await getDoc(doc(db, 'drops', keyHash));
    return !snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, dropPath);
  }
}

export async function createDrop(input: {
  password: string;
  label: string;
  content: string;
  files: File[];
}): Promise<StoredDropSummary> {
  if (input.content.length > MAX_TEXT_CHARS) {
    throw new Error('Text exceeds 500,000 characters');
  }
  if (input.files.length > MAX_FILES_PER_DROP) {
    throw new Error(`Max ${MAX_FILES_PER_DROP} files`);
  }

  let filesBytes = 0;
  for (const file of input.files) {
    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new Error(`${file.name} exceeds 4 MB`);
    }
    filesBytes += file.size;
  }

  const textBytes = new TextEncoder().encode(input.content).byteLength;
  const totalBytes = textBytes + filesBytes;
  if (totalBytes > MAX_TOTAL_DROP_BYTES) {
    throw new Error('Total size exceeds 9 MB');
  }

  const keyHash = await sha256Hex(input.password);
  const dropRef = doc(db, 'drops', keyHash);
  const accessToken = randomHex(20);
  const safeLabel = input.label.trim().slice(0, 120);

  // Atomically reserve the password document — never overwrites existing drops
  try {
    await runTransaction(db, async (tx) => {
      const existing = await tx.get(dropRef);
      if (existing.exists()) {
        throw new PasswordExistsError('Already exists');
      }
      tx.set(dropRef, {
        keyHash,
        label: safeLabel,
        content: input.content,
        createdAt: serverTimestamp(),
        textBytes,
        fileCount: input.files.length,
        totalBytes,
        accessToken,
      });
    });
  } catch (error) {
    if (error instanceof PasswordExistsError) {
      throw error;
    }
    if (
      error instanceof Error &&
      (error.message.includes('already exists') ||
        error.message.includes('PERMISSION_DENIED'))
    ) {
      // Double-check if the key was just created by another device
      const verify = await getDoc(dropRef).catch(() => null);
      if (verify?.exists()) {
        throw new PasswordExistsError('Already exists');
      }
    }
    handleFirestoreError(error, OperationType.CREATE, `drops/${keyHash}`);
  }

  const uploadedMeta: DropFileMeta[] = [];
  const createdFileRefs: Array<{ fileId: string; chunkCount: number }> = [];

  try {
    for (const file of input.files) {
      const fileId = `f_${randomHex(12)}`;
      const originalName = sanitizeFileName(file.name);
      const mimeType = (file.type || 'application/octet-stream').toLowerCase().slice(0, 128);
      const isPreviewableImage = SAFE_INLINE_IMAGES.has(mimeType);
      const buffer = new Uint8Array(await file.arrayBuffer());
      const chunkCount = Math.max(1, Math.ceil(buffer.byteLength / RAW_CHUNK_SIZE));

      if (chunkCount > MAX_CHUNKS_PER_FILE) {
        throw new Error(`${originalName} exceeds 4 MB`);
      }

      const fileRef = doc(db, 'drops', keyHash, 'files', fileId);
      await setDoc(fileRef, {
        id: fileId,
        originalName,
        mimeType,
        size: buffer.byteLength,
        chunkCount,
        isPreviewableImage,
      });
      createdFileRefs.push({ fileId, chunkCount });

      for (let i = 0; i < chunkCount; i += 1) {
        const start = i * RAW_CHUNK_SIZE;
        const end = Math.min(start + RAW_CHUNK_SIZE, buffer.byteLength);
        const slice = buffer.subarray(start, end);
        const chunkData = slice.length > 0 ? bytesToBase64(slice) : 'AA==';
        const chunkRef = doc(db, 'drops', keyHash, 'files', fileId, 'chunks', String(i));
        await setDoc(chunkRef, {
          index: i,
          data: chunkData,
        });
      }

      const blobUrl = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
      uploadedMeta.push({
        id: fileId,
        originalName,
        mimeType,
        size: buffer.byteLength,
        isPreviewableImage,
        url: blobUrl,
        downloadUrl: blobUrl,
      });
    }
  } catch (error) {
    // Roll back partially written drop so password is not left broken
    for (const entry of createdFileRefs) {
      for (let i = 0; i < entry.chunkCount; i += 1) {
        await deleteDoc(doc(db, 'drops', keyHash, 'files', entry.fileId, 'chunks', String(i))).catch(() => {});
      }
      await deleteDoc(doc(db, 'drops', keyHash, 'files', entry.fileId)).catch(() => {});
    }
    await deleteDoc(dropRef).catch(() => {});
    if (error instanceof Error && error.message.includes('exceeds')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `drops/${keyHash}/files`);
  }

  return {
    id: keyHash,
    label: safeLabel,
    createdAt: new Date().toISOString(),
    textBytes,
    fileCount: uploadedMeta.length,
    totalBytes,
    accessToken,
    files: uploadedMeta,
  };
}

export async function retrieveDrop(password: string): Promise<RetrievedDrop> {
  const keyHash = await sha256Hex(password);
  const dropPath = `drops/${keyHash}`;

  let snap;
  try {
    snap = await getDoc(doc(db, 'drops', keyHash));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, dropPath);
  }

  if (!snap.exists()) {
    throw new NotFoundError('Not found');
  }

  const data = snap.data();
  const files: DropFileMeta[] = [];

  if (typeof data.fileCount === 'number' && data.fileCount > 0) {
    const filesPath = `${dropPath}/files`;
    let fileDocs;
    try {
      fileDocs = await getDocs(query(collection(db, 'drops', keyHash, 'files'), limit(MAX_FILES_PER_DROP)));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, filesPath);
    }

    for (const fileDoc of fileDocs.docs) {
      const f = fileDoc.data();
      const fileId = typeof f.id === 'string' ? f.id : fileDoc.id;
      const mimeType = typeof f.mimeType === 'string' ? f.mimeType : 'application/octet-stream';
      const originalName = typeof f.originalName === 'string' ? f.originalName : 'file';
      const size = typeof f.size === 'number' ? f.size : 0;
      const isPreviewableImage = SAFE_INLINE_IMAGES.has(mimeType.toLowerCase());

      const chunksPath = `${filesPath}/${fileId}/chunks`;
      let chunkDocs;
      try {
        chunkDocs = await getDocs(
          query(
            collection(db, 'drops', keyHash, 'files', fileId, 'chunks'),
            orderBy('index', 'asc'),
            limit(MAX_CHUNKS_PER_FILE)
          )
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, chunksPath);
      }

      let blob: Blob;
      if (size === 0) {
        blob = new Blob([], { type: mimeType });
      } else {
        const parts = chunkDocs.docs.map((c) => {
          const raw = c.data().data;
          return typeof raw === 'string' ? base64ToBytes(raw) : new Uint8Array(0);
        });
        const merged = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
        let offset = 0;
        for (const p of parts) {
          merged.set(p, offset);
          offset += p.byteLength;
        }
        blob = new Blob([merged], { type: mimeType });
      }

      const blobUrl = URL.createObjectURL(blob);
      files.push({
        id: fileId,
        originalName,
        mimeType,
        size: size || blob.size,
        isPreviewableImage,
        url: blobUrl,
        downloadUrl: blobUrl,
      });
    }
  }

  return {
    id: keyHash,
    label: typeof data.label === 'string' ? data.label : '',
    content: typeof data.content === 'string' ? data.content : '',
    createdAt: formatCreatedAt(data.createdAt),
    textBytes: typeof data.textBytes === 'number' ? data.textBytes : 0,
    totalBytes: typeof data.totalBytes === 'number' ? data.totalBytes : 0,
    accessToken: typeof data.accessToken === 'string' ? data.accessToken : '',
    files,
  };
}

export async function deleteDrop(id: string, _accessToken: string): Promise<void> {
  const dropPath = `drops/${id}`;
  try {
    const fileDocs = await getDocs(query(collection(db, 'drops', id, 'files'), limit(MAX_FILES_PER_DROP)));
    for (const fileDoc of fileDocs.docs) {
      const fileId = fileDoc.id;
      const chunkDocs = await getDocs(
        query(collection(db, 'drops', id, 'files', fileId, 'chunks'), limit(MAX_CHUNKS_PER_FILE))
      );
      for (const chunkDoc of chunkDocs.docs) {
        await deleteDoc(doc(db, 'drops', id, 'files', fileId, 'chunks', chunkDoc.id));
      }
      await deleteDoc(doc(db, 'drops', id, 'files', fileId));
    }
    await deleteDoc(doc(db, 'drops', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, dropPath);
  }
}
