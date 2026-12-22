export interface Env {
  DB: D1Database;
  ENABLE_USER_REGISTRATION?: string;
}

export interface UserRow {
  username: string;
  password_hash: string;
  password_salt: string;
  created_at: number;
  updated_at: number;
}

export interface ProgressRow {
  username: string;
  document: string;
  progress: string;
  percentage: number;
  device: string;
  device_id: string | null;
  timestamp: number;
}

export interface ProgressResponse {
  document: string;
  percentage: number;
  progress: string;
  device: string;
  device_id?: string;
  timestamp: number;
}
