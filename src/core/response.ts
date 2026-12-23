import type { Response } from 'express';

export function success(res: Response, message: string): void {
  res.json({ success: true, message });
}

export function failure(res: Response, status: number, message: string): void {
  res.status(status).json({ success: false, message });
}
