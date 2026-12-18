import type { UserRole } from '../lib/constants';

export interface WorkerProfile {
  id: string;
  user_id: string;
  full_name: string;
  mobile: string;
  email: string;
  address: string;
}

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  mobile: string | null;
  profile_completed: boolean;
  worker_profile: WorkerProfile | null;
  /** Effective permissions for the user's role (enforced again by the server). */
  permissions?: string[];
}

export interface PartyDto {
  id: string;
  firm_name: string;
  owner_name: string;
  mobile: string;
  email: string | null;
  gstin: string;
  bill_address: string;
  ship_address: string;
  state: string;
  shop_id_opt: string | null;
  is_active: boolean;
  orders_count?: number;
  pending_count?: number;
  created_at?: string;
  updated_at?: string;
}
