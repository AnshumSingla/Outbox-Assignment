import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@reachinbox/shared';
import { logger } from './logger';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) => new HttpError(400, 'BAD_REQUEST', message, fields);
export const unauthorized = (message = 'Please sign in') => new HttpError(401, 'UNAUTHORIZED', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'NOT_FOUND', message);
export const conflict = (message: string) => new HttpError(409, 'CONFLICT', message);

export function zodFields(err: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const path = issue.path.join('.') || '_';
    if (!fields[path]) fields[path] = issue.message;
  }
  return fields;
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let status = 500;
  let body: ApiErrorBody = { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' } };

  if (err instanceof HttpError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) } };
  } else if (err instanceof ZodError) {
    status = 400;
    const fields = zodFields(err);
    body = { error: { code: 'VALIDATION', message: Object.values(fields)[0] ?? 'Invalid request', fields } };
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    body = { error: { code: 'BODY_TOO_LARGE', message: 'The request is too large.' } };
  } else if (err?.name === 'MulterError' && err.code !== 'LIMIT_FILE_SIZE') {
    status = 400;
    body = { error: { code: 'BAD_UPLOAD', message: 'The upload was rejected: too many files or fields, or an unexpected field.' } };
  } else if (err?.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    body = { error: { code: 'FILE_TOO_LARGE', message: 'An attachment is larger than the allowed size' } };
  } else {
    logger.error({ err }, 'unhandled error');
  }
  res.status(status).json(body);
};
