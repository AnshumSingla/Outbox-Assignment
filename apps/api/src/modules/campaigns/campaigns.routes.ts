import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { createCampaignSchema } from '@reachinbox/shared';
import { env } from '../../config/env';
import { badRequest } from '../../lib/errors';
import { requireAuth } from '../auth/auth.middleware';
import { createCampaign } from './campaigns.service';

export const uploadsDir = path.resolve(process.cwd(), 'uploads');

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    },
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(file.originalname).slice(0, 12)}`),
  }),
  limits: { fileSize: env.MAX_ATTACHMENT_MB * 1024 * 1024, files: 5, fields: 4, parts: 12, fieldSize: 1024 * 1024, headerPairs: 50 },
});

export const campaignsRouter = Router();

const removeFiles = (files: Express.Multer.File[]) => files.forEach((f) => fs.promises.unlink(f.path).catch(() => undefined));

/** multipart/form-data: `payload` (JSON, validated with the shared zod schema) + `attachments` files. */
campaignsRouter.post('/', requireAuth, upload.array('attachments', 5), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    let raw: unknown;
    try {
      raw = JSON.parse(String(req.body?.payload ?? ''));
    } catch {
      throw badRequest('Request body is not valid JSON');
    }
    const input = createCampaignSchema.parse(raw);
    const result = await createCampaign(
      req.userId,
      input,
      files.map((f) => ({ filename: f.originalname, mimeType: f.mimetype, size: f.size, storagePath: f.path })),
    );
    res.status(201).json(result);
  } catch (err) {
    removeFiles(files); // do not leave orphaned uploads behind when validation fails
    throw err;
  }
});
