import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps async Express 4 route handlers so rejected promises always flow
 * to the centralized JSON API error handler instead of hanging requests.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
