import { isDatabaseConnected } from '../config/database';

export interface HealthStatus {
  status: 'ok' | 'degraded';
  uptime: number;
  timestamp: string;
  database: 'connected' | 'disconnected';
}

export function getHealthStatus(): HealthStatus {
  const databaseConnected = isDatabaseConnected();

  return {
    status: databaseConnected ? 'ok' : 'degraded',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: databaseConnected ? 'connected' : 'disconnected',
  };
}
