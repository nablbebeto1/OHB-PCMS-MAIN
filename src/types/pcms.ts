export interface CampaignDay {
  id: number;
  campaign_id: number;
  day_number: number;
  day_label: string;
  campaign_date: string;
  day_type: 'REGULAR' | 'MOP_UP';
  is_locked: number | boolean;
}

export interface CampaignRoundSummary {
  campaign_id: number;
  round_number: number;
  round_label: string;
  code: string;
  name: string;
  status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  is_active: boolean;
  start_date: string;
  end_date: string;
  total_days: number;
  total_planned_target?: number;
  total_reports?: number;
  approved_reports?: number;
}

export interface CampaignYear {
  id: number;
  year: number;
  name: string;
  status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  is_active: boolean;
  is_default: boolean;
  rounds: CampaignRoundSummary[];
}

export interface Campaign {
  id: number;
  code: string;
  name: string;
  campaign_year: number;
  campaign_year_id?: number | null;
  round_number: number;
  round_label?: string;
  round_is_active?: boolean;
  year_is_active?: boolean;
  year_is_default?: boolean;
  vaccines_used: string[];
  nopv2_doses_per_vial: number;
  bopv_doses_per_vial: number;
  total_days: number;
  target_divisor_days: number;
  include_60_120m_in_total: boolean;
  include_lost_in_wastage: boolean;
  wastage_alert_threshold_pct: number;
  start_date: string;
  end_date: string;
  status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  days: CampaignDay[];
}

export interface RegionItem {
  id: number;
  code: string;
  name: string;
}

export interface ZoneItem {
  id: number;
  region_id: number;
  code: string;
  name: string;
  zone_type: string;
  region_name: string;
}

export interface WoredaItem {
  id: number;
  zone_id: number;
  code: string;
  name: string;
  zone_name: string;
  region_id: number;
  region_name: string;
}

export interface SettlementItem {
  id: number;
  woreda_id: number;
  code: string;
  name: string;
  kebele_name?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  coords_verified: boolean;
  is_security_affected: boolean;
  woreda_name: string;
  zone_name: string;
}

export type AppSection =
  | 'dashboard'
  | 'analytics'
  | 'commandRoom'
  | 'earlyWarnings'
  | 'gisMap'
  | 'dailyReports'
  | 'vaccines'
  | 'securityAreas'
  | 'surveillance'
  | 'zeroDose'
  | 'teamsAndSocMob'
  | 'importExport'
  | 'excelSync'
  | 'users'
  | 'campaignSettings'
  | 'emailSettings'
  | 'brandingSettings'
  | 'adminStructures'
  | 'systemAdmin'
  | 'auditNotifications';
