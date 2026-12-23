import type { ErrorRequestHandler, RequestHandler } from 'express';
import { failure } from '../core/response';
import { HttpError } from '../core/http-error';

export const notFound: RequestHandler = (_req, res) => {
  failure(res, 404, 'Route not found.');
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);

  if (error instanceof HttpError) {
    failure(res, error.status, error.message);
  } else if (error?.type === 'entity.parse.failed') {
    failure(res, 400, 'Invalid JSON body.');
  } else if (error?.type === 'entity.too.large') {
    failure(res, 413, 'Request body is too large.');
  } else {
    console.error('Unhandled API error:', error);
    failure(res, 500, 'Internal server error.');
  }
};
