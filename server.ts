import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const DB_FILE = path.resolve(DATA_DIR, 'drops.json');

const MAX_PASSWORD_LENGTH = 120;
const MAX_LABEL_LENGTH = 120;
const MAX_TEXT_BYTES = 2 * 1024 * 1024; // 2 MB plain text
const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_FILES_PER_DROP = 10;

// Only allow inline rendering for safe raster images (never SVG/HTML/XML)
const SAFE_INLINE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

interface StoredFileRecord {
  id: string;
  storedName: string;
  originalName: string;
  mimeType: string;
  size: number;
}

interface DropRecord {
  id: string;
  password: string;
  label: string;
  content: string;
  files: StoredFileRecord[];
  createdAt: string;
  textBytes: number;
  totalBytes: number;
  accessToken: string;
}

interface FileLookupEntry {
  file: StoredFileRecord;
  drop: DropRecord;
}

// Ensure persistent directories exist
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// In-memory indexes backed by atomic JSON persistence on disk
const dropsByPassword = new Map<string, DropRecord>();
const dropsById = new Map<string, DropRecord>();
const filesById = new Map<string, FileLookupEntry>();

function loadDatabase(): void {
  if (!fs.existsSync(DB_FILE)) {
    return;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return;
    }
    for (const item of parsed) {
      if (
        item &&
        typeof item.id === 'string' &&
        typeof item.password === 'string' &&
        typeof item.accessToken === 'string' &&
        Array.isArray(item.files)
      ) {
        const record: DropRecord = {
          id: item.id,
          password: item.password,
          label: typeof item.label === 'string' ? item.label : '',
          content: typeof item.content === 'string' ? item.content : '',
          files: item.files,
          createdAt:
            typeof item.createdAt === 'string'
              ? item.createdAt
              : new Date().toISOString(),
          textBytes:
            typeof item.textBytes === 'number'
              ? item.textBytes
              : Buffer.byteLength(typeof item.content === 'string' ? item.content : '', 'utf8'),
          totalBytes: typeof item.totalBytes === 'number' ? item.totalBytes : 0,
          accessToken: item.accessToken,
        };
        dropsByPassword.set(record.password, record);
        dropsById.set(record.id, record);
        for (const f of record.files) {
          if (f && typeof f.id === 'string') {
            filesById.set(f.id, { file: f, drop: record });
          }
        }
      }
    }
  } catch (err) {
    console.error('Failed to read drops database file:', err);
  }
}

function persistDatabase(): void {
  const records = Array.from(dropsById.values());
  const tmpFile = `${DB_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

loadDatabase();

function sanitizeOriginalFilename(rawName: string): string {
  const base = path.basename(rawName || 'file');
  const cleaned = base
    .replace(/[\r\n\0"\\/:*?<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return 'file';
  }
  return cleaned.slice(0, 180);
}

function safeExtension(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase();
  if (/^\.[a-z0-9]{1,12}$/.test(ext)) {
    return ext;
  }
  return '';
}

function resolveUploadPath(storedName: string): string | null {
  if (!storedName || path.basename(storedName) !== storedName) {
    return null;
  }
  const resolved = path.resolve(UPLOADS_DIR, storedName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function unlinkFilesQuietly(files: Express.Multer.File[] | undefined): void {
  if (!files || files.length === 0) {
    return;
  }
  for (const file of files) {
    try {
      if (file.path && fs.existsSync(file.path)) {
        const resolved = path.resolve(file.path);
        if (resolved.startsWith(UPLOADS_DIR + path.sep)) {
          fs.unlinkSync(resolved);
        }
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

function tokensEqual(provided: string, expected: string): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function serializeFileMeta(file: StoredFileRecord, accessToken: string) {
  const encodedToken = encodeURIComponent(accessToken);
  const isPreviewableImage = SAFE_INLINE_IMAGE_TYPES.has(file.mimeType.toLowerCase());
  return {
    id: file.id,
    originalName: file.originalName,
    mimeType: file.mimeType,
    size: file.size,
    isPreviewableImage,
    url: `/api/files/${encodeURIComponent(file.id)}?token=${encodedToken}${isPreviewableImage ? '&inline=1' : ''}`,
    downloadUrl: `/api/files/${encodeURIComponent(file.id)}?token=${encodedToken}`,
  };
}

function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const asciiFallback = filename
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function normalizePassword(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const cleanName = sanitizeOriginalFilename(file.originalname);
    const ext = safeExtension(cleanName);
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_FILES_PER_DROP,
    fieldSize: MAX_TEXT_BYTES + 4096,
  },
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Health check for automatic backend detection
app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, mode: 'node' });
});

// Check whether a password is already stored (never lists passwords)
app.get('/api/drops/check', (req: Request, res: Response) => {
  const raw = typeof req.query.password === 'string' ? req.query.password : '';
  const password = normalizePassword(raw);
  if (!password) {
    res.status(400).json({ error: 'Password is required.' });
    return;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    res.status(400).json({
      error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
    });
    return;
  }
  const available = !dropsByPassword.has(password);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ available });
});

// Store new content (text, images, files) behind a unique password — NEVER overwrites
app.post('/api/drops', (req: Request, res: Response) => {
  upload.array('files', MAX_FILES_PER_DROP)(req, res, (uploadErr: unknown) => {
    const uploadedFiles = Array.isArray(req.files)
      ? (req.files as Express.Multer.File[])
      : [];

    if (uploadErr) {
      unlinkFilesQuietly(uploadedFiles);
      if (uploadErr instanceof multer.MulterError) {
        if (uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: 'Each file must be 25 MB or smaller.',
          });
          return;
        }
        if (uploadErr.code === 'LIMIT_FILE_COUNT') {
          res.status(400).json({
            error: `You can attach up to ${MAX_FILES_PER_DROP} files per drop.`,
          });
          return;
        }
        if (uploadErr.code === 'LIMIT_FIELD_VALUE') {
          res.status(413).json({
            error: 'Text content exceeds the 2 MB limit.',
          });
          return;
        }
      }
      res.status(400).json({
        error: 'Unable to process uploaded files. Please try again.',
      });
      return;
    }

    const password = normalizePassword(req.body?.password);
    const label =
      typeof req.body?.label === 'string'
        ? req.body.label.trim().slice(0, MAX_LABEL_LENGTH)
        : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';

    if (!password) {
      unlinkFilesQuietly(uploadedFiles);
      res.status(400).json({ error: 'Please enter a password to store your content.' });
      return;
    }

    if (password.length > MAX_PASSWORD_LENGTH) {
      unlinkFilesQuietly(uploadedFiles);
      res.status(400).json({
        error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
      });
      return;
    }

    const textBytes = Buffer.byteLength(content, 'utf8');
    if (textBytes > MAX_TEXT_BYTES) {
      unlinkFilesQuietly(uploadedFiles);
      res.status(413).json({ error: 'Text content exceeds the 2 MB limit.' });
      return;
    }

    if (content.trim().length === 0 && uploadedFiles.length === 0) {
      unlinkFilesQuietly(uploadedFiles);
      res.status(400).json({
        error: 'Please paste text or attach at least one image or file.',
      });
      return;
    }

    // Strict non-overwrite check right before atomic commit
    if (dropsByPassword.has(password)) {
      unlinkFilesQuietly(uploadedFiles);
      res.status(409).json({
        code: 'PASSWORD_EXISTS',
        error: 'This password already exists. Please choose another password.',
      });
      return;
    }

    const storedFiles: StoredFileRecord[] = uploadedFiles.map((file) => ({
      id: crypto.randomUUID(),
      storedName: file.filename,
      originalName: sanitizeOriginalFilename(file.originalname),
      mimeType:
        typeof file.mimetype === 'string' && file.mimetype.trim()
          ? file.mimetype.trim().toLowerCase()
          : 'application/octet-stream',
      size: file.size,
    }));

    const filesTotalBytes = storedFiles.reduce((sum, f) => sum + f.size, 0);
    const totalBytes = textBytes + filesTotalBytes;

    const record: DropRecord = {
      id: crypto.randomUUID(),
      password,
      label,
      content,
      files: storedFiles,
      createdAt: new Date().toISOString(),
      textBytes,
      totalBytes,
      accessToken: crypto.randomBytes(24).toString('hex'),
    };

    try {
      dropsByPassword.set(record.password, record);
      dropsById.set(record.id, record);
      for (const f of storedFiles) {
        filesById.set(f.id, { file: f, drop: record });
      }
      persistDatabase();
    } catch (err) {
      dropsByPassword.delete(record.password);
      dropsById.delete(record.id);
      for (const f of storedFiles) {
        filesById.delete(f.id);
      }
      unlinkFilesQuietly(uploadedFiles);
      console.error('Failed to persist drop:', err);
      res.status(500).json({ error: 'Could not save content. Please try again.' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      id: record.id,
      label: record.label,
      createdAt: record.createdAt,
      textBytes: record.textBytes,
      fileCount: record.files.length,
      totalBytes: record.totalBytes,
      accessToken: record.accessToken,
      files: record.files.map((f) => serializeFileMeta(f, record.accessToken)),
    });
  });
});

// Retrieve stored content by password (POST keeps password out of URL logs)
app.post('/api/drops/retrieve', express.json({ limit: '64kb' }), (req: Request, res: Response) => {
  const password = normalizePassword(req.body?.password);
  if (!password) {
    res.status(400).json({ error: 'Please enter a password.' });
    return;
  }

  const record = dropsByPassword.get(password);
  if (!record) {
    res.status(404).json({
      code: 'NOT_FOUND',
      error: 'No content found for that password. Check spelling and capitalization.',
    });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    id: record.id,
    label: record.label,
    content: record.content,
    createdAt: record.createdAt,
    textBytes: record.textBytes,
    totalBytes: record.totalBytes,
    accessToken: record.accessToken,
    files: record.files.map((f) => serializeFileMeta(f, record.accessToken)),
  });
});

// Serve stored file or image preview gated by per-drop access token
app.get('/api/files/:fileId', (req: Request, res: Response) => {
  const fileId = typeof req.params.fileId === 'string' ? req.params.fileId : '';
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const wantsInline = req.query.inline === '1';

  const entry = filesById.get(fileId);
  if (!entry || !tokensEqual(token, entry.drop.accessToken)) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  const resolvedPath = resolveUploadPath(entry.file.storedName);
  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    res.status(404).json({ error: 'File is no longer available.' });
    return;
  }

  const isSafeImage = SAFE_INLINE_IMAGE_TYPES.has(entry.file.mimeType.toLowerCase());
  const disposition: 'inline' | 'attachment' =
    wantsInline && isSafeImage ? 'inline' : 'attachment';
  const contentType = isSafeImage
    ? entry.file.mimeType
    : entry.file.mimeType === 'application/pdf' ||
        entry.file.mimeType.startsWith('text/plain') ||
        entry.file.mimeType.startsWith('video/') ||
        entry.file.mimeType.startsWith('audio/')
      ? entry.file.mimeType
      : 'application/octet-stream';

  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    buildContentDisposition(disposition, entry.file.originalName)
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');

  const stream = fs.createReadStream(resolvedPath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read file.' });
    } else {
      res.end();
    }
  });
  stream.pipe(res);
});

// Delete a drop (frees the password for future reuse) using verified per-drop token
app.delete('/api/drops/:dropId', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
  const dropId = typeof req.params.dropId === 'string' ? req.params.dropId : '';
  const authHeader = req.get('Authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const bodyToken = typeof req.body?.token === 'string' ? req.body.token : '';
  const token = bearerToken || bodyToken;

  const record = dropsById.get(dropId);
  if (!record || !tokensEqual(token, record.accessToken)) {
    res.status(404).json({ error: 'Drop not found.' });
    return;
  }

  for (const f of record.files) {
    filesById.delete(f.id);
    const resolvedPath = resolveUploadPath(f.storedName);
    if (resolvedPath && fs.existsSync(resolvedPath)) {
      try {
        fs.unlinkSync(resolvedPath);
      } catch {
        // Continue cleanup
      }
    }
  }

  dropsById.delete(record.id);
  dropsByPassword.delete(record.password);

  try {
    persistDatabase();
  } catch (err) {
    console.error('Failed to persist deletion:', err);
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({ deleted: true });
});

// Return JSON 404 for unknown API routes
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

async function startServer(): Promise<void> {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Passdrop server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
