import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';

export type UploadFolder = 'logos' | 'qr' | 'companies' | 'products' | 'broadcasts';
export type AllowedImageExtension = '.png' | '.jpg' | '.webp';

const ALLOWED_UPLOAD_FOLDERS = new Set<string>([
  'logos',
  'qr',
  'companies',
  'products',
  'broadcasts',
]);

const EXT_TO_MIME: Record<AllowedImageExtension, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

export const UPLOADS_ROOT = env.UPLOADS_DIR
  ? path.resolve(env.UPLOADS_DIR)
  : path.resolve(process.cwd(), 'uploads');

function ensureFolder(folder: UploadFolder): string {
  const dir = path.join(UPLOADS_ROOT, folder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const MIME_TO_ALLOWED_EXT: Record<string, AllowedImageExtension> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
};

export function detectImageExtensionFromBuffer(header: Buffer): AllowedImageExtension | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return '.png';
  }

  // JPEG: FF D8 FF
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return '.jpg';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }

  return null;
}

export function createUploadMiddleware(folder: UploadFolder) {
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, ensureFolder(folder));
    },
    filename: (_req, file, cb) => {
      // Never trust client file.originalname extension; derive strictly from MIME allowlist
      const safeExt = MIME_TO_ALLOWED_EXT[file.mimetype.toLowerCase()];
      if (!safeExt) {
        cb(new HttpError(400, 'Only PNG, JPG, or WEBP image files are allowed'), '');
        return;
      }
      const unique = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${safeExt}`;
      cb(null, unique);
    },
  });

  return multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const safeExt = MIME_TO_ALLOWED_EXT[file.mimetype.toLowerCase()];
      if (!safeExt) {
        cb(new HttpError(400, 'Only PNG, JPG, or WEBP image files are allowed'));
        return;
      }
      cb(null, true);
    },
  });
}

function collectUploadedFiles(req: Request): Express.Multer.File[] {
  const list: Express.Multer.File[] = [];
  if (req.file) list.push(req.file);
  if (Array.isArray(req.files)) {
    list.push(...req.files);
  } else if (req.files && typeof req.files === 'object') {
    for (const group of Object.values(req.files)) {
      if (Array.isArray(group)) list.push(...group);
    }
  }
  return list;
}

function unlinkSafely(filePath: string) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
}

export async function verifyUploadedImagesMagicBytes(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const files = collectUploadedFiles(req);
  if (files.length === 0) {
    next();
    return;
  }

  try {
    for (const file of files) {
      const fh = await fs.promises.open(file.path, 'r');
      const header = Buffer.alloc(12);
      try {
        const { bytesRead } = await fh.read(header, 0, 12, 0);
        const verifiedExt = detectImageExtensionFromBuffer(header.subarray(0, bytesRead));
        if (!verifiedExt) {
          throw new HttpError(
            400,
            'Uploaded file failed image validation: magic bytes must be valid PNG, JPG, or WEBP'
          );
        }

        const currentExt = path.extname(file.filename).toLowerCase();
        if (currentExt !== verifiedExt) {
          const newFilename = `${path.basename(file.filename, currentExt)}${verifiedExt}`;
          const newPath = path.join(path.dirname(file.path), newFilename);
          await fs.promises.rename(file.path, newPath);
          file.filename = newFilename;
          file.path = newPath;
        }

        const folder = path.basename(path.dirname(file.path));
        if (ALLOWED_UPLOAD_FOLDERS.has(folder) && req.tenantId) {
          const mimeType = EXT_TO_MIME[verifiedExt];
          const fileBuffer = await fs.promises.readFile(file.path);
          await prisma.uploadedAsset.upsert({
            where: {
              tenant_id_folder_filename: {
                tenant_id: req.tenantId,
                folder,
                filename: file.filename,
              },
            },
            create: {
              tenant_id: req.tenantId,
              folder,
              filename: file.filename,
              mime_type: mimeType,
              data: fileBuffer,
            },
            update: {
              mime_type: mimeType,
              data: fileBuffer,
            },
          });
        }
      } finally {
        await fh.close();
      }
    }

    next();
  } catch (err) {
    for (const file of files) {
      unlinkSafely(file.path);
    }
    next(err);
  }
}

const SERVED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export async function guardServedUploadFile(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next(new HttpError(405, 'Method not allowed'));
    return;
  }

  let decodedPath = '';
  try {
    decodedPath = decodeURIComponent(req.path || '');
  } catch {
    next(new HttpError(400, 'Invalid upload path'));
    return;
  }

  const ext = path.extname(decodedPath).toLowerCase();
  if (!SERVED_IMAGE_EXTENSIONS.has(ext)) {
    next(new HttpError(404, 'Not found'));
    return;
  }

  const normalizedRel = decodedPath.replace(/^\/+/, '');
  const resolved = path.resolve(UPLOADS_ROOT, normalizedRel);
  if (!resolved.startsWith(`${UPLOADS_ROOT}${path.sep}`)) {
    next(new HttpError(403, 'Forbidden'));
    return;
  }

  try {
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile()) {
      next(new HttpError(404, 'Not found'));
      return;
    }

    const fh = await fs.promises.open(resolved, 'r');
    const header = Buffer.alloc(12);
    try {
      const { bytesRead } = await fh.read(header, 0, 12, 0);
      const detected = detectImageExtensionFromBuffer(header.subarray(0, bytesRead));
      if (!detected) {
        next(new HttpError(403, 'Forbidden: invalid image file'));
        return;
      }
    } finally {
      await fh.close();
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'none'; script-src 'none'"
    );
    next();
  } catch {
    // Fallback to persistent PostgreSQL asset store (survives Render Free tier restarts/ephemeral disk wipes)
    const parts = normalizedRel.split('/');
    if (parts.length === 2 && ALLOWED_UPLOAD_FOLDERS.has(parts[0]) && parts[1] === path.basename(parts[1])) {
      try {
        const asset = await prisma.uploadedAsset.findFirst({
          where: {
            folder: parts[0],
            filename: parts[1],
          },
          select: {
            mime_type: true,
            data: true,
          },
        });
        if (asset) {
          const buf = Buffer.from(asset.data);
          const detected = detectImageExtensionFromBuffer(buf);
          if (!detected) {
            next(new HttpError(403, 'Forbidden: invalid image file'));
            return;
          }
          // Warm local disk cache so future asset requests skip remote DB round trips
          void fs.promises
            .mkdir(path.dirname(resolved), { recursive: true })
            .then(() => fs.promises.writeFile(resolved, buf))
            .catch(() => undefined);
          res.setHeader('Content-Type', asset.mime_type);
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'none'; script-src 'none'"
          );
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.send(buf);
          return;
        }
      } catch {
        // Fall through to 404
      }
    }
    next();
  }
}

export async function readStoredUploadBuffer(
  publicUrl: string | null | undefined,
  tenantId?: string
): Promise<Buffer | null> {
  if (!publicUrl || !publicUrl.startsWith('/uploads/')) return null;
  const rel = publicUrl.slice('/uploads/'.length).replace(/^\/+/, '');
  const parts = rel.split('/');
  if (parts.length !== 2) return null;
  const [folder, filename] = parts;
  if (!folder || !filename || !ALLOWED_UPLOAD_FOLDERS.has(folder)) return null;
  if (filename !== path.basename(filename)) return null;
  if (!SERVED_IMAGE_EXTENSIONS.has(path.extname(filename).toLowerCase())) return null;

  const fullPath = path.resolve(UPLOADS_ROOT, folder, filename);
  if (fullPath.startsWith(`${UPLOADS_ROOT}${path.sep}`) && fs.existsSync(fullPath)) {
    try {
      const diskBuf = await fs.promises.readFile(fullPath);
      if (detectImageExtensionFromBuffer(diskBuf)) {
        return diskBuf;
      }
    } catch {
      // Fall back to DB asset below
    }
  }

  try {
    const asset = await prisma.uploadedAsset.findFirst({
      where: {
        ...(tenantId ? { tenant_id: tenantId } : {}),
        folder,
        filename,
      },
      select: { data: true },
    });
    if (!asset) return null;
    const dbBuf = Buffer.from(asset.data);
    if (!detectImageExtensionFromBuffer(dbBuf)) return null;
    if (fullPath.startsWith(`${UPLOADS_ROOT}${path.sep}`)) {
      void fs.promises
        .mkdir(path.dirname(fullPath), { recursive: true })
        .then(() => fs.promises.writeFile(fullPath, dbBuf))
        .catch(() => undefined);
    }
    return dbBuf;
  } catch {
    return null;
  }
}

export function toPublicUploadUrl(folder: UploadFolder, filename: string): string {
  const safeName = path.basename(filename);
  return `/uploads/${folder}/${safeName}`;
}
