<?php
declare(strict_types=1);

// Single-file PHP backend for Passdrop (no MySQL, no Composer required).
// Upload this file alongside the contents of dist/ into your PHP host's public folder (e.g. htdocs/).

const MAX_PASSWORD_LENGTH = 120;
const MAX_LABEL_LENGTH = 120;
const MAX_TEXT_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_FILES_PER_DROP = 10;

const SAFE_INLINE_IMAGES = [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
];

$dataDir = __DIR__ . DIRECTORY_SEPARATOR . 'data';
$uploadsDir = $dataDir . DIRECTORY_SEPARATOR . 'uploads';
$dbFile = $dataDir . DIRECTORY_SEPARATOR . 'drops.json';
$lockFile = $dataDir . DIRECTORY_SEPARATOR . '.lock';
$htaccessFile = $dataDir . DIRECTORY_SEPARATOR . '.htaccess';

if (!is_dir($uploadsDir)) {
    @mkdir($uploadsDir, 0755, true);
}
if (!file_exists($htaccessFile)) {
    @file_put_contents(
        $htaccessFile,
        "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n"
    );
}

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

function respondJson(int $status, array $payload): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function normalizePassword(mixed $value): string {
    if (!is_string($value)) {
        return '';
    }
    return trim($value);
}

function sanitizeFilename(string $raw): string {
    $base = basename($raw);
    $cleaned = preg_replace('/[\r\n\0"\\\\\/:*?<>|]+/', '_', $base) ?? 'file';
    $cleaned = trim(preg_replace('/\s+/', ' ', $cleaned) ?? '');
    if ($cleaned === '') {
        return 'file';
    }
    return mb_substr($cleaned, 0, 180, 'UTF-8');
}

function safeExtension(string $filename): string {
    $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
    if ($ext !== '' && preg_match('/^[a-z0-9]{1,12}$/', $ext)) {
        return '.' . $ext;
    }
    return '';
}

function generateUuid(): string {
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
}

function loadDrops(string $dbFile): array {
    if (!file_exists($dbFile)) {
        return [];
    }
    $raw = @file_get_contents($dbFile);
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function saveDropsAtomic(string $dbFile, array $drops): bool {
    $tmp = $dbFile . '.' . bin2hex(random_bytes(6)) . '.tmp';
    $encoded = json_encode(array_values($drops), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded === false) {
        return false;
    }
    if (@file_put_contents($tmp, $encoded, LOCK_EX) === false) {
        @unlink($tmp);
        return false;
    }
    if (!@rename($tmp, $dbFile)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

function withExclusiveLock(string $lockFile, callable $fn): mixed {
    $fp = @fopen($lockFile, 'c+');
    if ($fp === false) {
        respondJson(500, ['error' => 'Storage unavailable.']);
    }
    if (!flock($fp, LOCK_EX)) {
        fclose($fp);
        respondJson(500, ['error' => 'Storage busy.']);
    }
    try {
        return $fn();
    } finally {
        flock($fp, LOCK_UN);
        fclose($fp);
    }
}

function detectMimeType(string $path): string {
    if (function_exists('finfo_open')) {
        $finfo = @finfo_open(FILEINFO_MIME_TYPE);
        if ($finfo !== false) {
            $mime = @finfo_file($finfo, $path);
            finfo_close($finfo);
            if (is_string($mime) && trim($mime) !== '') {
                return strtolower(trim($mime));
            }
        }
    }
    return 'application/octet-stream';
}

function serializeFileMeta(array $file, string $accessToken): array {
    $id = rawurlencode((string)$file['id']);
    $tok = rawurlencode($accessToken);
    $mime = strtolower((string)($file['mimeType'] ?? 'application/octet-stream'));
    $isPreviewable = in_array($mime, SAFE_INLINE_IMAGES, true);
    return [
        'id' => (string)$file['id'],
        'originalName' => (string)$file['originalName'],
        'mimeType' => $mime,
        'size' => (int)$file['size'],
        'isPreviewableImage' => $isPreviewable,
        'url' => './api.php?action=file&id=' . $id . '&token=' . $tok . ($isPreviewable ? '&inline=1' : ''),
        'downloadUrl' => './api.php?action=file&id=' . $id . '&token=' . $tok,
    ];
}

function resolveUploadPath(string $uploadsDir, string $storedName): ?string {
    if ($storedName === '' || basename($storedName) !== $storedName) {
        return null;
    }
    $realBase = realpath($uploadsDir);
    $realFile = realpath($uploadsDir . DIRECTORY_SEPARATOR . $storedName);
    if ($realBase === false || $realFile === false) {
        return null;
    }
    if (strpos($realFile, $realBase . DIRECTORY_SEPARATOR) !== 0) {
        return null;
    }
    return $realFile;
}

function normalizeUploadedFiles(array $filesField): array {
    $out = [];
    if (!isset($filesField['name'])) {
        return $out;
    }
    if (!is_array($filesField['name'])) {
        $out[] = [
            'name' => (string)$filesField['name'],
            'tmp_name' => (string)$filesField['tmp_name'],
            'error' => (int)$filesField['error'],
            'size' => (int)$filesField['size'],
        ];
        return $out;
    }
    $count = count($filesField['name']);
    for ($i = 0; $i < $count; $i++) {
        $out[] = [
            'name' => (string)$filesField['name'][$i],
            'tmp_name' => (string)$filesField['tmp_name'][$i],
            'error' => (int)$filesField['error'][$i],
            'size' => (int)$filesField['size'][$i],
        ];
    }
    return $out;
}

function getBearerToken(): string {
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if (str_starts_with($header, 'Bearer ')) {
        return trim(substr($header, 7));
    }
    return '';
}

function buildContentDisposition(string $disposition, string $filename): string {
    $ascii = preg_replace('/[^\x20-\x7E]/', '_', $filename) ?? 'file';
    $ascii = str_replace(['"', '\\'], '_', $ascii);
    $encoded = rawurlencode($filename);
    return $disposition . '; filename="' . $ascii . "\"; filename*=UTF-8''" . $encoded;
}

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$action = strtolower(trim((string)($_GET['action'] ?? '')));

if ($action === 'ping' && $method === 'GET') {
    respondJson(200, ['ok' => true, 'mode' => 'php']);
}

if ($action === 'check' && $method === 'GET') {
    $password = normalizePassword($_GET['password'] ?? '');
    if ($password === '') {
        respondJson(400, ['error' => 'Password is required.']);
    }
    if (mb_strlen($password, 'UTF-8') > MAX_PASSWORD_LENGTH) {
        respondJson(400, ['error' => 'Password too long.']);
    }
    $drops = loadDrops($dbFile);
    $exists = false;
    foreach ($drops as $drop) {
        if (isset($drop['password']) && is_string($drop['password']) && $drop['password'] === $password) {
            $exists = true;
            break;
        }
    }
    respondJson(200, ['available' => !$exists]);
}

if ($action === 'create' && $method === 'POST') {
    $password = normalizePassword($_POST['password'] ?? '');
    $label = trim((string)($_POST['label'] ?? ''));
    if (mb_strlen($label, 'UTF-8') > MAX_LABEL_LENGTH) {
        $label = mb_substr($label, 0, MAX_LABEL_LENGTH, 'UTF-8');
    }
    $content = is_string($_POST['content'] ?? null) ? $_POST['content'] : '';

    if ($password === '') {
        respondJson(400, ['error' => 'Please enter a password.']);
    }
    if (mb_strlen($password, 'UTF-8') > MAX_PASSWORD_LENGTH) {
        respondJson(400, ['error' => 'Password too long.']);
    }
    $textBytes = strlen($content);
    if ($textBytes > MAX_TEXT_BYTES) {
        respondJson(413, ['error' => 'Text exceeds 2 MB limit.']);
    }

    $rawUploads = isset($_FILES['files']) && is_array($_FILES['files'])
        ? normalizeUploadedFiles($_FILES['files'])
        : [];
    $validUploads = array_values(array_filter($rawUploads, fn($f) => $f['error'] !== UPLOAD_ERR_NO_FILE));

    if (count($validUploads) > MAX_FILES_PER_DROP) {
        respondJson(400, ['error' => 'Max ' . MAX_FILES_PER_DROP . ' files per drop.']);
    }
    if (trim($content) === '' && count($validUploads) === 0) {
        respondJson(400, ['error' => 'Add text or a file.']);
    }

    foreach ($validUploads as $u) {
        if ($u['error'] !== UPLOAD_ERR_OK) {
            respondJson(400, ['error' => 'File upload failed.']);
        }
        if ($u['size'] > MAX_FILE_SIZE_BYTES) {
            respondJson(413, ['error' => 'Each file must be 25 MB or smaller.']);
        }
    }

    withExclusiveLock($lockFile, function () use (
        $dbFile,
        $uploadsDir,
        $password,
        $label,
        $content,
        $textBytes,
        $validUploads
    ): void {
        $drops = loadDrops($dbFile);
        foreach ($drops as $existing) {
            if (isset($existing['password']) && $existing['password'] === $password) {
                respondJson(409, [
                    'code' => 'PASSWORD_EXISTS',
                    'error' => 'Already exists — choose another password.',
                ]);
            }
        }

        $storedFiles = [];
        $movedPaths = [];
        $filesTotalBytes = 0;

        foreach ($validUploads as $u) {
            $cleanOriginal = sanitizeFilename($u['name']);
            $ext = safeExtension($cleanOriginal);
            $storedName = generateUuid() . $ext;
            $destPath = $uploadsDir . DIRECTORY_SEPARATOR . $storedName;

            if (!move_uploaded_file($u['tmp_name'], $destPath)) {
                foreach ($movedPaths as $p) {
                    @unlink($p);
                }
                respondJson(500, ['error' => 'Failed to store uploaded file.']);
            }
            $movedPaths[] = $destPath;
            $mime = detectMimeType($destPath);
            $size = (int)filesize($destPath);
            $filesTotalBytes += $size;

            $storedFiles[] = [
                'id' => generateUuid(),
                'storedName' => $storedName,
                'originalName' => $cleanOriginal,
                'mimeType' => $mime,
                'size' => $size,
            ];
        }

        $accessToken = bin2hex(random_bytes(24));
        $record = [
            'id' => generateUuid(),
            'password' => $password,
            'label' => $label,
            'content' => $content,
            'files' => $storedFiles,
            'createdAt' => gmdate('c'),
            'textBytes' => $textBytes,
            'totalBytes' => $textBytes + $filesTotalBytes,
            'accessToken' => $accessToken,
        ];

        $drops[] = $record;
        if (!saveDropsAtomic($dbFile, $drops)) {
            foreach ($movedPaths as $p) {
                @unlink($p);
            }
            respondJson(500, ['error' => 'Could not save data.']);
        }

        respondJson(201, [
            'id' => $record['id'],
            'label' => $record['label'],
            'createdAt' => $record['createdAt'],
            'textBytes' => $record['textBytes'],
            'fileCount' => count($record['files']),
            'totalBytes' => $record['totalBytes'],
            'accessToken' => $record['accessToken'],
            'files' => array_map(fn($f) => serializeFileMeta($f, $record['accessToken']), $record['files']),
        ]);
    });
}

if ($action === 'retrieve' && $method === 'POST') {
    $rawBody = file_get_contents('php://input');
    $body = is_string($rawBody) ? json_decode($rawBody, true) : null;
    $password = normalizePassword(is_array($body) ? ($body['password'] ?? '') : '');

    if ($password === '') {
        respondJson(400, ['error' => 'Please enter a password.']);
    }

    $drops = loadDrops($dbFile);
    foreach ($drops as $record) {
        if (isset($record['password']) && is_string($record['password']) && $record['password'] === $password) {
            $token = (string)$record['accessToken'];
            $files = is_array($record['files'] ?? null) ? $record['files'] : [];
            respondJson(200, [
                'id' => (string)$record['id'],
                'label' => (string)($record['label'] ?? ''),
                'content' => (string)($record['content'] ?? ''),
                'createdAt' => (string)($record['createdAt'] ?? ''),
                'textBytes' => (int)($record['textBytes'] ?? 0),
                'totalBytes' => (int)($record['totalBytes'] ?? 0),
                'accessToken' => $token,
                'files' => array_map(fn($f) => serializeFileMeta($f, $token), $files),
            ]);
        }
    }

    respondJson(404, [
        'code' => 'NOT_FOUND',
        'error' => 'Not found',
    ]);
}

if ($action === 'file' && $method === 'GET') {
    $fileId = trim((string)($_GET['id'] ?? ''));
    $token = trim((string)($_GET['token'] ?? ''));
    $wantsInline = ($_GET['inline'] ?? '') === '1';

    if ($fileId === '' || $token === '') {
        respondJson(404, ['error' => 'File not found.']);
    }

    $drops = loadDrops($dbFile);
    $foundFile = null;
    $foundToken = null;
    foreach ($drops as $drop) {
        foreach (($drop['files'] ?? []) as $file) {
            if (($file['id'] ?? '') === $fileId) {
                $foundFile = $file;
                $foundToken = (string)($drop['accessToken'] ?? '');
                break 2;
            }
        }
    }

    if ($foundFile === null || $foundToken === null || !hash_equals($foundToken, $token)) {
        respondJson(404, ['error' => 'File not found.']);
    }

    $resolvedPath = resolveUploadPath($uploadsDir, (string)($foundFile['storedName'] ?? ''));
    if ($resolvedPath === null || !is_file($resolvedPath)) {
        respondJson(404, ['error' => 'File not available.']);
    }

    $mime = strtolower((string)($foundFile['mimeType'] ?? 'application/octet-stream'));
    $isSafeImage = in_array($mime, SAFE_INLINE_IMAGES, true);
    $disposition = ($wantsInline && $isSafeImage) ? 'inline' : 'attachment';
    $contentType = $isSafeImage
        ? $mime
        : (($mime === 'application/pdf' || str_starts_with($mime, 'text/plain') || str_starts_with($mime, 'video/') || str_starts_with($mime, 'audio/'))
            ? $mime
            : 'application/octet-stream');

    header('Content-Type: ' . $contentType);
    header('Content-Disposition: ' . buildContentDisposition($disposition, (string)$foundFile['originalName']));
    header('Content-Length: ' . filesize($resolvedPath));
    header('Cache-Control: private, max-age=300');
    readfile($resolvedPath);
    exit;
}

if ($action === 'delete' && $method === 'DELETE') {
    $dropId = trim((string)($_GET['id'] ?? ''));
    $token = getBearerToken();
    if ($token === '') {
        $rawBody = file_get_contents('php://input');
        $body = is_string($rawBody) ? json_decode($rawBody, true) : null;
        $token = is_array($body) && is_string($body['token'] ?? null) ? trim($body['token']) : '';
    }

    if ($dropId === '' || $token === '') {
        respondJson(404, ['error' => 'Drop not found.']);
    }

    withExclusiveLock($lockFile, function () use ($dbFile, $uploadsDir, $dropId, $token): void {
        $drops = loadDrops($dbFile);
        $remaining = [];
        $deleted = null;

        foreach ($drops as $drop) {
            if (($drop['id'] ?? '') === $dropId) {
                $expected = (string)($drop['accessToken'] ?? '');
                if ($expected !== '' && hash_equals($expected, $token)) {
                    $deleted = $drop;
                    continue;
                }
            }
            $remaining[] = $drop;
        }

        if ($deleted === null) {
            respondJson(404, ['error' => 'Drop not found.']);
        }

        foreach (($deleted['files'] ?? []) as $file) {
            $resolvedPath = resolveUploadPath($uploadsDir, (string)($file['storedName'] ?? ''));
            if ($resolvedPath !== null && is_file($resolvedPath)) {
                @unlink($resolvedPath);
            }
        }

        saveDropsAtomic($dbFile, $remaining);
        respondJson(200, ['deleted' => true]);
    });
}

respondJson(404, ['error' => 'Not found.']);
