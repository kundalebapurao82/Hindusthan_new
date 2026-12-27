import type { UserRole } from '../lib/constants';

export interface TenantSummary {
  id: string;
  slug: string;
  shop_name: string;
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
  plan: string;
  trial_ends_at?: string | null;
}

export interface AuthShopSettingsSummary {
  id: string;
  firm_name: string;
  logo_url: string | null;
  address: string;
  state: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
}

export interface AuthUser {
  id: string;
  username: string;
  email?: string | null;
  auth_provider?: 'LOCAL' | 'GOOGLE';
  avatar_url?: string | null;
  role: UserRole;
  tenant_id: string | null;
  mobile: string | null;
  profile_completed: boolean;
  is_active: boolean;
  full_name: string | null;
  permissions: string[];
  tenant?: TenantSummary | null;
  shop_settings?: AuthShopSettingsSummary | null;
}

export interface LoginResponse {
  user: AuthUser;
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
  city?: string;
  state: string;
  opening_balance?: number;
  opening_balance_type?: 'DR' | 'CR';
  credit_days?: number;
  shop_id_opt: string | null;
  is_active: boolean;
  created_at?: string;
  orders_count?: number;
}

export interface ShopRegistrationPayload {
  shopName: string;
  ownerName: string;
  username: string;
  password: string;
  mobile: string;
  state: string;
  gstin?: string;
  address?: string;
}
