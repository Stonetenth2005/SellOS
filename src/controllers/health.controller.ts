import { Request, Response } from 'express';
import { getHealthStatus, HealthStatus } from '../services/health.service';
import { ApiSuccessResponse } from '../types';

export function getHealth(_req: Request, res: Response<ApiSuccessResponse<HealthStatus>>): void {
  const health = getHealthStatus();
  const statusCode = health.status === 'ok' ? 200 : 503;
  res.status(statusCode).json({ success: true, data: health });
}
