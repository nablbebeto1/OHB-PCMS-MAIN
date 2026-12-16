import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { normalizeGeoKey } from '../utils/csv.ts';

export type DatasetType =
  | 'COMBINED_DAILY_WORKBOOK'
  | 'VACCINATION_COVERAGE'
  | 'TEAM_REPORTING'
  | 'VACCINE_UTILIZATION'
  | 'SURVEILLANCE_SECURITY'
  | 'ZERO_DOSE_MISSED'
  | 'REGIONAL_ZONAL_WOREDA_SUMMARY';

export type ConflictMode = 'INSERT_NEW' | 'UPDATE_EXISTING' | 'UPSERT';
export type TargetReportStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED';

export interface DatasetFieldDef {
  key: string;
  label: string;
  required?: boolean;
  type: 'text' | 'int' | 'date' | 'day' | 'enum';
  aliases: string[];
  positionalFallback?: string;
  sampleValue: string | number;
  description: string;
}

export interface DatasetDefinition {
  id: DatasetType;
  title: string;
  subtitle: string;
  targetTables: string[];
  supportsMultiDaySheets: boolean;
  fields: DatasetFieldDef[];
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function safeKey(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean || FORBIDDEN_PROTO_KEYS.has(clean)) return '';
  return clean;
}

export function normalizeHeaderToken(input: string): string {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const CORE_GEO_FIELDS: DatasetFieldDef[] = [
  {
    key: 'region',
    label: 'Region',
    required: false,
    type: 'text',
    aliases: ['region', 'region_name', 'reg', 'killil'],
    positionalFallback: 'column_B',
    sampleValue: 'Oromia',
    description: 'Administrative Region name (defaults to Oromia when omitted)',
  },
  {
    key: 'zone',
    label: 'Zone',
    required: true,
    type: 'text',
    aliases: ['zone', 'zone_name', 'zonal_name', 'sub_region', 'subregion'],
    positionalFallback: 'column_C',
    sampleValue: 'Arsi Zone',
    description: 'Administrative Zone name (required)',
  },
  {
    key: 'woreda',
    label: 'Woreda / District',
    required: true,
    type: 'text',
    aliases: ['woreda', 'woreda_name', 'district', 'district_name', 'town', 'woreda_town'],
    positionalFallback: 'column_D',
    sampleValue: 'Asella',
    description: 'Woreda or Town administration name (required)',
  },
  {
    key: 'settlement',
    label: 'Settlement / Kebele',
    required: false,
    type: 'text',
    aliases: ['settlement', 'settlement_name', 'kebele', 'kebele_name', 'ganda', 'village', 'site'],
    sampleValue: '',
    description: 'Optional settlement or kebele name',
  },
  {
    key: 'campaignYear',
    label: 'Campaign Year',
    required: false,
    type: 'int',
    aliases: ['campaign_year', 'year', 'camp_year'],
    sampleValue: 2026,
    description: 'Optional campaign year check (must match selected year if present)',
  },
  {
    key: 'campaignRound',
    label: 'Campaign Round',
    required: false,
    type: 'text',
    aliases: ['campaign_round', 'round', 'round_number', 'round_label'],
    sampleValue: 'Round 1',
    description: 'Optional campaign round check (must match selected round if present)',
  },
  {
    key: 'campaignDay',
    label: 'Campaign Day',
    required: false,
    type: 'day',
    aliases: ['campaign_day', 'day', 'day_number', 'day_label', 'reporting_day'],
    sampleValue: 'Day 1',
    description: 'Day number or label (auto-detected from Day1..Day6 sheet name if omitted)',
  },
  {
    key: 'reportingDate',
    label: 'Reporting Date',
    required: false,
    type: 'date',
    aliases: ['reporting_date', 'report_date', 'date', 'campaign_date', 'entry_date'],
    sampleValue: '2026-03-01',
    description: 'Campaign reporting date (YYYY-MM-DD or Excel date)',
  },
];

const VACCINATION_COHORT_FIELDS: DatasetFieldDef[] = [
  {
    key: 'plannedTarget',
    label: 'Planned Target (0-59m)',
    required: false,
    type: 'int',
    aliases: ['planned_target', 'total_planned_target', 'target', 'target_population', 'target_0_59m', 'planned_pop'],
    positionalFallback: 'column_F',
    sampleValue: 18500,
    description: 'Woreda planned target population',
  },
  {
    key: 'age0_11VaccBefore',
    label: '0-11m Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['0_11m_vacc_before', '0_11_vaccinated_before', 'age_0_11m_vaccinated_before', '0_11m_prev_vacc', '0_11m_vacc'],
    positionalFallback: 'column_H',
    sampleValue: 420,
    description: 'Children 0–11 months previously vaccinated',
  },
  {
    key: 'age0_11NotVaccBefore',
    label: '0-11m Not Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['0_11m_not_vacc_before', '0_11_not_vaccinated_before', 'age_0_11m_not_vaccinated_before', '0_11m_unvacc', '0_11m_zero_dose'],
    positionalFallback: 'column_I',
    sampleValue: 65,
    description: 'Children 0–11 months not previously vaccinated',
  },
  {
    key: 'age12_59VaccBefore',
    label: '12-59m Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['12_59m_vacc_before', '12_59_vaccinated_before', 'age_12_59m_vaccinated_before', '12_59m_prev_vacc', '12_59m_vacc'],
    positionalFallback: 'column_J',
    sampleValue: 2650,
    description: 'Children 12–59 months previously vaccinated',
  },
  {
    key: 'age12_59NotVaccBefore',
    label: '12-59m Not Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['12_59m_not_vacc_before', '12_59_not_vaccinated_before', 'age_12_59m_not_vaccinated_before', '12_59m_unvacc'],
    positionalFallback: 'column_K',
    sampleValue: 110,
    description: 'Children 12–59 months not previously vaccinated',
  },
  {
    key: 'age60_120VaccBefore',
    label: '60-120m Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['60_120m_vacc_before', '60_120_vaccinated_before', 'age_60_120m_vaccinated_before', '60_120m_vacc'],
    positionalFallback: 'column_L',
    sampleValue: 310,
    description: 'Children 60–120 months previously vaccinated',
  },
  {
    key: 'age60_120NotVaccBefore',
    label: '60-120m Not Vaccinated Before',
    required: false,
    type: 'int',
    aliases: ['60_120m_not_vacc_before', '60_120_not_vaccinated_before', 'age_60_120m_not_vaccinated_before', '60_120m_unvacc'],
    positionalFallback: 'column_M',
    sampleValue: 25,
    description: 'Children 60–120 months not previously vaccinated',
  },
];

export const DATASET_DEFINITIONS: Record<DatasetType, DatasetDefinition> = {
  COMBINED_DAILY_WORKBOOK: {
    id: 'COMBINED_DAILY_WORKBOOK',
    title: 'Combined Daily Campaign Workbook (Round 1 / Full SIA)',
    subtitle: 'Multi-worksheet daily operational dataset (Targets, 0-120m Vaccination, nOPV2/bOPV Stock, AFP/AEFI, SocMob, Zero-Dose & Teams)',
    targetTables: [
      'campaign_targets',
      'daily_reports',
      'vaccination_records',
      'vaccine_inventory',
      'surveillance_alerts',
      'social_mobilization_records',
      'zero_dose_records',
      'under_vaccinated_records',
      'vaccination_teams',
    ],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      ...VACCINATION_COHORT_FIELDS,
      { key: 'nopv2Rec', label: 'nOPV2 Vials Received', type: 'int', aliases: ['nopv2_received', 'nopv2_rec', 'nopv2_vials_received'], positionalFallback: 'column_Q', sampleValue: 90, description: 'nOPV2 vials received' },
      { key: 'nopv2Used', label: 'nOPV2 Vials Used', type: 'int', aliases: ['nopv2_used', 'nopv2_vials_used'], positionalFallback: 'column_R', sampleValue: 70, description: 'nOPV2 vials fully used' },
      { key: 'nopv2Part', label: 'nOPV2 Partially Used', type: 'int', aliases: ['nopv2_part', 'nopv2_partially_used'], positionalFallback: 'column_S', sampleValue: 2, description: 'nOPV2 partially used vials' },
      { key: 'nopv2RetGood', label: 'nOPV2 Returned Good', type: 'int', aliases: ['nopv2_returned_good', 'nopv2_ret_good', 'nopv2_vials_returned_unused_good'], positionalFallback: 'column_T', sampleValue: 15, description: 'nOPV2 unused vials returned in good condition' },
      { key: 'nopv2Broken', label: 'nOPV2 Broken', type: 'int', aliases: ['nopv2_broken', 'nopv2_vials_broken'], positionalFallback: 'column_U', sampleValue: 0, description: 'nOPV2 broken vials' },
      { key: 'nopv2BadVvm', label: 'nOPV2 Bad VVM', type: 'int', aliases: ['nopv2_bad_vvm', 'nopv2_vvm', 'nopv2_vials_returned_bad_vvm'], positionalFallback: 'column_V', sampleValue: 0, description: 'nOPV2 vials with bad VVM' },
      { key: 'nopv2Lost', label: 'nOPV2 Lost', type: 'int', aliases: ['nopv2_lost', 'nopv2_vials_lost'], positionalFallback: 'column_W', sampleValue: 0, description: 'nOPV2 lost vials' },
      { key: 'bopvRec', label: 'bOPV Vials Received', type: 'int', aliases: ['bopv_received', 'bopv_rec', 'bopv_vials_received'], positionalFallback: 'column_Y', sampleValue: 180, description: 'bOPV vials received' },
      { key: 'bopvUsed', label: 'bOPV Vials Used', type: 'int', aliases: ['bopv_used', 'bopv_vials_used'], positionalFallback: 'column_Z', sampleValue: 160, description: 'bOPV vials fully used' },
      { key: 'bopvPart', label: 'bOPV Partially Used', type: 'int', aliases: ['bopv_part', 'bopv_partially_used'], positionalFallback: 'column_AA', sampleValue: 4, description: 'bOPV partially used vials' },
      { key: 'bopvRetGood', label: 'bOPV Returned Good', type: 'int', aliases: ['bopv_returned_good', 'bopv_ret_good', 'bopv_vials_returned_unused_good'], positionalFallback: 'column_AB', sampleValue: 16, description: 'bOPV unused vials returned in good condition' },
      { key: 'bopvBroken', label: 'bOPV Broken', type: 'int', aliases: ['bopv_broken', 'bopv_vials_broken'], positionalFallback: 'column_AC', sampleValue: 0, description: 'bOPV broken vials' },
      { key: 'bopvBadVvm', label: 'bOPV Bad VVM', type: 'int', aliases: ['bopv_bad_vvm', 'bopv_vvm', 'bopv_vials_returned_bad_vvm'], positionalFallback: 'column_AD', sampleValue: 0, description: 'bOPV vials with bad VVM' },
      { key: 'bopvLost', label: 'bOPV Lost', type: 'int', aliases: ['bopv_lost', 'bopv_vials_lost'], positionalFallback: 'column_AE', sampleValue: 0, description: 'bOPV lost vials' },
      { key: 'afpCount', label: 'AFP Suspect Cases', type: 'int', aliases: ['afp', 'afp_cases', 'afp_count', 'afp_alerts'], positionalFallback: 'column_AG', sampleValue: 0, description: 'Acute Flaccid Paralysis alerts count' },
      { key: 'aefiCount', label: 'AEFI Cases', type: 'int', aliases: ['aefi', 'aefi_cases', 'aefi_count', 'aefi_alerts'], positionalFallback: 'column_AH', sampleValue: 0, description: 'Adverse Events Following Immunization count' },
      { key: 'hhVisited', label: 'Households Visited', type: 'int', aliases: ['households_visited', 'hh_visited', 'hh_mobilized'], positionalFallback: 'column_AI', sampleValue: 2100, description: 'Households visited by mobilizers' },
      { key: 'groupDisc', label: 'Caregivers Group Discussions', type: 'int', aliases: ['group_discussions', 'caregivers_group_discussions', 'group_disc'], positionalFallback: 'column_AJ', sampleValue: 85, description: 'Caregiver group discussions' },
      { key: 'homeIpc', label: 'Caregivers Home IPC', type: 'int', aliases: ['home_ipc', 'caregivers_home_ipc', 'ipc'], positionalFallback: 'column_AK', sampleValue: 940, description: 'Home IPC caregiver sessions' },
      { key: 'zdIdentified', label: 'Zero-Dose Identified', type: 'int', aliases: ['zero_dose_identified', 'zd_identified', 'zd_id'], positionalFallback: 'column_AL', sampleValue: 18, description: 'Zero-dose children identified' },
      { key: 'zdVaccinated', label: 'Zero-Dose Vaccinated', type: 'int', aliases: ['zero_dose_vaccinated', 'zd_vaccinated', 'zd_vacc'], positionalFallback: 'column_AM', sampleValue: 18, description: 'Zero-dose children vaccinated' },
      { key: 'uvIdentified', label: 'Under-Vaccinated Identified', type: 'int', aliases: ['under_vaccinated_identified', 'uv_identified', 'uv_id'], positionalFallback: 'column_AN', sampleValue: 30, description: 'Under-vaccinated children identified' },
      { key: 'uvVaccinated', label: 'Under-Vaccinated Vaccinated', type: 'int', aliases: ['under_vaccinated_vaccinated', 'uv_vaccinated', 'uv_vacc'], positionalFallback: 'column_AO', sampleValue: 28, description: 'Under-vaccinated children vaccinated' },
      { key: 'teamsPlanned', label: 'Teams Planned / Deployed', type: 'int', aliases: ['teams_planned', 'teams_deployed', 'planned_teams'], positionalFallback: 'column_AP', sampleValue: 24, description: 'Vaccination teams deployed' },
      { key: 'teamsReported', label: 'Teams Reported', type: 'int', aliases: ['teams_reported', 'reported_teams'], positionalFallback: 'column_AQ', sampleValue: 24, description: 'Vaccination teams that submitted reports' },
      { key: 'remarks', label: 'Remarks', type: 'text', aliases: ['remarks', 'notes', 'comment', 'comments'], positionalFallback: 'column_AR', sampleValue: 'Round 1 verified field entry', description: 'Operational notes/remarks' },
    ],
  },
  VACCINATION_COVERAGE: {
    id: 'VACCINATION_COVERAGE',
    title: 'Administrative Vaccination Coverage & Targets',
    subtitle: 'Planned targets and age-disaggregated doses (0–11m, 12–59m, 60–120m) per woreda & campaign day',
    targetTables: ['campaign_targets', 'daily_reports', 'vaccination_records'],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      ...VACCINATION_COHORT_FIELDS,
      { key: 'remarks', label: 'Remarks', type: 'text', aliases: ['remarks', 'notes', 'comment'], sampleValue: 'Verified tally', description: 'Optional administrative remarks' },
    ],
  },
  TEAM_REPORTING: {
    id: 'TEAM_REPORTING',
    title: 'Vaccination Team Deployment & Reporting',
    subtitle: 'Teams deployed, expected to report, and reported per campaign day and woreda',
    targetTables: ['daily_reports', 'vaccination_teams'],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: 'teamsDeployed', label: 'Teams Deployed', required: true, type: 'int', aliases: ['teams_deployed', 'teams_planned', 'deployed_teams'], sampleValue: 28, description: 'Number of deployed vaccination teams' },
      { key: 'teamsExpected', label: 'Teams Expected to Report', type: 'int', aliases: ['teams_expected_to_report', 'teams_expected', 'expected_teams'], sampleValue: 28, description: 'Teams expected to report (defaults to deployed)' },
      { key: 'teamsReported', label: 'Teams Reported', required: true, type: 'int', aliases: ['teams_reported', 'reported_teams', 'teams_submitted'], sampleValue: 27, description: 'Teams that reported on time' },
      { key: 'geoNote', label: 'Geographical Assignment Note', type: 'text', aliases: ['geographical_assignment_note', 'assignment_note', 'geo_note'], sampleValue: 'Kebeles 01-09 covered', description: 'Optional team deployment area note' },
      { key: 'performanceNotes', label: 'Performance Notes', type: 'text', aliases: ['performance_notes', 'notes', 'remarks'], sampleValue: '1 mobile team delayed due to rain', description: 'Optional performance notes' },
    ],
  },
  VACCINE_UTILIZATION: {
    id: 'VACCINE_UTILIZATION',
    title: 'Vaccine Utilization & Cold-Chain Stock',
    subtitle: 'Vaccine stock balances, vials used, wastage, VVM status, and batch ledger entries (nOPV2 / bOPV / IPV)',
    targetTables: ['daily_reports', 'vaccine_inventory', 'vaccine_transactions'],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: 'vaccineType', label: 'Vaccine Type', required: true, type: 'enum', aliases: ['vaccine_type', 'vaccine', 'antigen', 'product'], sampleValue: 'nOPV2', description: 'nOPV2, bOPV, IPV, or OTHER' },
      { key: 'vialsOpening', label: 'Vials Opening Balance', type: 'int', aliases: ['vials_opening', 'opening_vials', 'opening_balance'], sampleValue: 10, description: 'Opening balance vials' },
      { key: 'vialsReceived', label: 'Vials Received', type: 'int', aliases: ['vials_received', 'received_vials', 'vials_rec'], sampleValue: 80, description: 'Received vials' },
      { key: 'vialsDistributed', label: 'Vials Distributed', type: 'int', aliases: ['vials_distributed', 'distributed_vials'], sampleValue: 0, description: 'Distributed vials' },
      { key: 'vialsUsed', label: 'Vials Used', required: true, type: 'int', aliases: ['vials_used', 'used_vials'], sampleValue: 65, description: 'Vials fully used' },
      { key: 'vialsPartiallyUsed', label: 'Vials Partially Used', type: 'int', aliases: ['vials_partially_used', 'partially_used_vials', 'partial_vials'], sampleValue: 3, description: 'Vials partially used' },
      { key: 'vialsReturnedGood', label: 'Vials Returned (Unused Good)', type: 'int', aliases: ['vials_returned_unused_good', 'vials_returned_good', 'returned_good'], sampleValue: 20, description: 'Unused vials returned in good condition' },
      { key: 'vialsBroken', label: 'Vials Broken', type: 'int', aliases: ['vials_broken', 'broken_vials'], sampleValue: 1, description: 'Broken vials' },
      { key: 'vialsBadVvm', label: 'Vials Bad VVM', type: 'int', aliases: ['vials_returned_bad_vvm', 'vials_bad_vvm', 'bad_vvm'], sampleValue: 0, description: 'Vials returned with bad VVM' },
      { key: 'vialsLost', label: 'Vials Lost', type: 'int', aliases: ['vials_lost', 'lost_vials'], sampleValue: 0, description: 'Lost or unaccounted vials' },
      { key: 'batchNumber', label: 'Batch Number', type: 'text', aliases: ['batch_number', 'lot_number', 'batch'], sampleValue: 'NOPV-2026-A1', description: 'Optional vaccine lot/batch number' },
      { key: 'expiryDate', label: 'Expiry Date', type: 'date', aliases: ['expiry_date', 'exp_date'], sampleValue: '2027-06-30', description: 'Optional batch expiry date' },
      { key: 'vvmStage', label: 'VVM Stage (1-4)', type: 'int', aliases: ['vvm_stage', 'vvm'], sampleValue: 1, description: 'Optional VVM stage 1 to 4' },
      { key: 'referenceNote', label: 'Reference Note', type: 'text', aliases: ['reference_note', 'remarks', 'notes'], sampleValue: 'Cold chain verified', description: 'Optional vaccine ledger note' },
    ],
  },
  SURVEILLANCE_SECURITY: {
    id: 'SURVEILLANCE_SECURITY',
    title: 'Surveillance (AFP/AEFI) & Security-Affected Areas',
    subtitle: 'Security-affected settlement accessibility, unreached populations, and AFP/AEFI surveillance alerts',
    targetTables: ['security_affected_areas', 'daily_reports', 'surveillance_alerts'],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: 'accessibilityStatus', label: 'Accessibility Status', type: 'enum', aliases: ['accessibility_status', 'access_status', 'security_status'], sampleValue: 'PARTIALLY_ACCESSIBLE', description: 'ACCESSIBLE, PARTIALLY_ACCESSIBLE, INACCESSIBLE, ACCESS_RESTORED, UNDER_ASSESSMENT' },
      { key: 'unreachedPopulation', label: 'Unreached Population', type: 'int', aliases: ['unreached_population', 'unreached_pop', 'unreached_children'], sampleValue: 1200, description: 'Estimated unreached population in settlement' },
      { key: 'securityClassification', label: 'Security Classification', type: 'text', aliases: ['security_classification', 'classification', 'security_type'], sampleValue: 'CONFLICT_AFFECTED', description: 'Security classification label' },
      { key: 'afpCount', label: 'AFP Cases', type: 'int', aliases: ['afp', 'afp_cases', 'afp_count'], sampleValue: 0, description: 'Suspected AFP case alerts' },
      { key: 'aefiCount', label: 'AEFI Cases', type: 'int', aliases: ['aefi', 'aefi_cases', 'aefi_count'], sampleValue: 1, description: 'AEFI alerts' },
      { key: 'responsibleOfficer', label: 'Responsible Officer', type: 'text', aliases: ['responsible_officer', 'responsible_officer_name', 'officer'], sampleValue: 'Dr. Dawit Bekele', description: 'Designated follow-up officer' },
      { key: 'followUpNotes', label: 'Operational / Follow-Up Notes', type: 'text', aliases: ['follow_up_notes', 'operational_remarks', 'remarks', 'notes'], sampleValue: 'Hit-and-run outreach coordinated', description: 'Surveillance/security follow-up details' },
    ],
  },
  ZERO_DOSE_MISSED: {
    id: 'ZERO_DOSE_MISSED',
    title: 'Zero-Dose & Under-Vaccinated Children',
    subtitle: 'Identified, linked, and vaccinated zero-dose and under-vaccinated children tracking',
    targetTables: ['daily_reports', 'zero_dose_records', 'under_vaccinated_records'],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: 'zdIdentified', label: 'Zero-Dose Identified', type: 'int', aliases: ['zd_identified', 'zero_dose_identified'], sampleValue: 22, description: 'Zero-dose children identified' },
      { key: 'zdLinked', label: 'Zero-Dose Linked', type: 'int', aliases: ['zd_linked', 'zero_dose_linked'], sampleValue: 20, description: 'Zero-dose children linked to RI' },
      { key: 'zdVaccinated', label: 'Zero-Dose Vaccinated', type: 'int', aliases: ['zd_vaccinated', 'zero_dose_vaccinated'], sampleValue: 20, description: 'Zero-dose children vaccinated' },
      { key: 'uvIdentified', label: 'Under-Vaccinated Identified', type: 'int', aliases: ['uv_identified', 'under_vaccinated_identified'], sampleValue: 35, description: 'Under-vaccinated children identified' },
      { key: 'uvLinked', label: 'Under-Vaccinated Linked', type: 'int', aliases: ['uv_linked', 'under_vaccinated_linked'], sampleValue: 32, description: 'Under-vaccinated children linked to RI' },
      { key: 'uvVaccinated', label: 'Under-Vaccinated Vaccinated', type: 'int', aliases: ['uv_vaccinated', 'under_vaccinated_vaccinated'], sampleValue: 32, description: 'Under-vaccinated children vaccinated' },
      { key: 'uniqueChildCode', label: 'Unique Child Code (Optional)', type: 'text', aliases: ['unique_child_code', 'child_code'], sampleValue: '', description: 'Optional deduplication code' },
      { key: 'followUpNotes', label: 'Follow-up Notes', type: 'text', aliases: ['follow_up_notes', 'notes', 'remarks'], sampleValue: 'Referred to local health post', description: 'Optional follow-up notes' },
    ],
  },
  REGIONAL_ZONAL_WOREDA_SUMMARY: {
    id: 'REGIONAL_ZONAL_WOREDA_SUMMARY',
    title: 'Regional / Zonal / Woreda Targets & Summary',
    subtitle: 'Planned target allocations (0–11m, 12–59m, 60–120m, total) and woreda/kebele baseline summaries',
    targetTables: ['campaign_targets'],
    supportsMultiDaySheets: false,
    fields: [
      ...CORE_GEO_FIELDS.filter((f) => f.key !== 'campaignDay' && f.key !== 'reportingDate'),
      { key: 'plannedTarget', label: 'Total Planned Target', required: true, type: 'int', aliases: ['planned_target', 'total_planned_target', 'target', 'target_population'], sampleValue: 24500, description: 'Total planned target population' },
      { key: 'target0_11m', label: 'Target 0-11m', type: 'int', aliases: ['target_0_11m', '0_11m_target'], sampleValue: 4900, description: 'Target cohort 0–11 months' },
      { key: 'target12_59m', label: 'Target 12-59m', type: 'int', aliases: ['target_12_59m', '12_59m_target'], sampleValue: 19600, description: 'Target cohort 12–59 months' },
      { key: 'target60_120m', label: 'Target 60-120m', type: 'int', aliases: ['target_60_120m', '60_120m_target'], sampleValue: 0, description: 'Optional target cohort 60–120 months' },
      { key: 'dailyTargetOverride', label: 'Daily Target Override', type: 'int', aliases: ['daily_target_override', 'daily_target'], sampleValue: 6125, description: 'Optional fixed daily target override' },
    ],
  },
};

export interface ParsedWorksheetRow {
  rowNumber: number;
  worksheet: string;
  cells: Record<string, string>;
}

export interface DetectedColumnInfo {
  colKey: string;
  colLetter: string;
  label: string;
  sampleValues: string[];
}

export interface ParsedWorkbookSheet {
  worksheet: string;
  isSummarySheet: boolean;
  detectedDayNumber: number | null;
  headerRowNumber: number;
  dataStartRowNumber: number;
  totalRows: number;
  dataRowCount: number;
  isOhbPositionalLayout: boolean;
  columns: DetectedColumnInfo[];
  rows: ParsedWorksheetRow[];
}

export interface ParsedWorkbookResult {
  fileExt: 'xlsx' | 'xls' | 'csv';
  sheets: ParsedWorkbookSheet[];
  allColumns: DetectedColumnInfo[];
  totalRows: number;
}

function colIndexToLetters(idxZeroBased: number): string {
  let n = idxZeroBased + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function excelCellToString(val: ExcelJS.CellValue): string {
  if (val == null) return '';
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) {
      if (val.result instanceof Date) return val.result.toISOString().slice(0, 10);
      return String(val.result);
    }
    if ('formula' in val) return `=${val.formula}`;
    if ('text' in val && val.text !== undefined) return String(val.text);
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => String(r.text || '')).join('');
    }
  }
  return String(val);
}

function parseCsvMatrix(content: string): string[][] {
  const clean = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  return rows;
}

const KNOWN_HEADER_HINTS = new Set([
  'region',
  'zone',
  'woreda',
  'district',
  'settlement',
  'kebele',
  'target',
  'planned_target',
  'total_planned_target',
  'day',
  'campaign_day',
  'date',
  'reporting_date',
  'vaccine_type',
  'vials_used',
  'teams_deployed',
  'teams_reported',
  'afp',
  'aefi',
  'accessibility_status',
  'unreached_population',
  'zd_identified',
  'uv_identified',
]);

function detectSheetStructure(sheetName: string, matrix: string[][]): ParsedWorkbookSheet {
  const maxScan = Math.min(matrix.length, 10);
  const maxCols = Math.min(
    120,
    matrix.reduce((mx, row) => Math.max(mx, row.length), 0)
  );

  // Detect OHB Round 1 4-row grouped header layout or standard 1-row header
  let bestHeaderRow = 1;
  let bestScore = -1;
  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r] || [];
    let score = 0;
    let nonEmpty = 0;
    for (let c = 0; c < maxCols; c++) {
      const txt = (row[c] || '').trim();
      if (!txt) continue;
      nonEmpty++;
      const tok = normalizeHeaderToken(txt);
      if (KNOWN_HEADER_HINTS.has(tok) || tok.includes('woreda') || tok.includes('zone') || tok.includes('vacc')) {
        score += 5;
      } else if (!/^-?\d+(\.\d+)?$/.test(txt)) {
        score += 1;
      }
    }
    if (nonEmpty >= 2 && score > bestScore) {
      bestScore = score;
      bestHeaderRow = r + 1;
    }
  }

  // Check if rows 1..4 represent a true OHB multi-row grouped header (bestHeaderRow >= 3 with col C=Zone / col D=Woreda)
  let isOhbPositionalLayout = false;
  if (bestHeaderRow >= 3 && matrix.length >= 5) {
    const joinedR1_4 = matrix
      .slice(0, 4)
      .map((row) => row.slice(0, 35).join(' '))
      .join(' ')
      .toLowerCase();
    const colCHasZone = [0, 1, 2, 3].some((r) => /zone/i.test((matrix[r]?.[2] || '').trim()));
    const colDHasWoreda = [0, 1, 2, 3].some((r) => /woreda/i.test((matrix[r]?.[3] || '').trim()));
    if (colCHasZone && colDHasWoreda && (joinedR1_4.includes('nopv2') || joinedR1_4.includes('bopv') || joinedR1_4.includes('0-11'))) {
      isOhbPositionalLayout = true;
    }
  }

  const dataStartRowNumber = isOhbPositionalLayout ? Math.max(5, bestHeaderRow + 1) : bestHeaderRow + 1;
  const columns: DetectedColumnInfo[] = [];

  for (let c = 0; c < maxCols; c++) {
    const colLetter = colIndexToLetters(c);
    const colKey = `column_${colLetter}`;
    let label = '';
    if (isOhbPositionalLayout) {
      const parts = [0, 1, 2, 3]
        .map((r) => (matrix[r]?.[c] || '').trim())
        .filter((v, idx, arr) => v !== '' && arr.indexOf(v) === idx);
      label = parts.join(' / ');
    } else {
      label = (matrix[bestHeaderRow - 1]?.[c] || '').trim();
    }
    const samples: string[] = [];
    for (let r = dataStartRowNumber - 1; r < matrix.length && samples.length < 3; r++) {
      const v = (matrix[r]?.[c] || '').trim();
      if (v) samples.push(v);
    }
    if (!label && samples.length === 0) continue;
    columns.push({
      colKey,
      colLetter,
      label: label || `Column ${colLetter}`,
      sampleValues: samples,
    });
  }

  const rows: ParsedWorksheetRow[] = [];
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r] || [];
    const cells: Record<string, string> = Object.create(null);
    let hasValue = false;
    for (let c = 0; c < maxCols; c++) {
      const val = (row[c] ?? '').trim();
      if (val !== '') hasValue = true;
      const colKey = `column_${colIndexToLetters(c)}`;
      cells[colKey] = val;
    }
    if (hasValue) {
      rows.push({
        rowNumber: r + 1,
        worksheet: sheetName,
        cells,
      });
    }
  }

  const dayMatch = sheetName.match(/(?:day|d)\s*[-_ ]*(\d+)/i);
  const detectedDayNumber = dayMatch ? Number(dayMatch[1]) : null;
  const isSummarySheet = /^summary|overview|dashboard|pivot/i.test(sheetName.trim());

  return {
    worksheet: sheetName,
    isSummarySheet,
    detectedDayNumber,
    headerRowNumber: bestHeaderRow,
    dataStartRowNumber,
    totalRows: rows.length,
    dataRowCount: rows.filter((r) => r.rowNumber >= dataStartRowNumber).length,
    isOhbPositionalLayout,
    columns,
    rows,
  };
}

export function validateUploadMagicBytes(buffer: Buffer, ext: string): { ok: boolean; error?: string } {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (ext === 'xlsx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      return { ok: false, error: 'File content does not match valid .xlsx OOXML format (missing PK signature).' };
    }
    return { ok: true };
  }
  if (ext === 'xls') {
    const isOle2 =
      buffer.length >= 4 &&
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0;
    const headText = buffer.subarray(0, 256).toString('utf8').trimStart();
    const isXmlSpreadsheet = headText.startsWith('<?xml') || headText.startsWith('<Workbook');
    if (!isOle2 && !isXmlSpreadsheet) {
      return { ok: false, error: 'File content does not match valid legacy .xls Excel format.' };
    }
    return { ok: true };
  }
  if (ext === 'csv') {
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (sample.includes(0x00)) {
      return { ok: false, error: 'Uploaded CSV contains binary null bytes and cannot be parsed safely.' };
    }
    return { ok: true };
  }
  return { ok: false, error: 'Unsupported file format. Only .xlsx, .xls, and .csv files are accepted.' };
}

export async function parseUploadedSpreadsheet(buffer: Buffer, ext: 'xlsx' | 'xls' | 'csv'): Promise<ParsedWorkbookResult> {
  const sheets: ParsedWorkbookSheet[] = [];
  const MAX_ROWS_PER_SHEET = 25000;

  if (ext === 'csv') {
    const matrix = parseCsvMatrix(buffer.toString('utf8')).slice(0, MAX_ROWS_PER_SHEET);
    sheets.push(detectSheetStructure('CSV_Data', matrix));
  } else if (ext === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    wb.eachSheet((ws) => {
      const matrix: string[][] = [];
      const rowLimit = Math.min(ws.rowCount || 0, MAX_ROWS_PER_SHEET);
      const colLimit = Math.min(ws.columnCount || 65, 120);
      for (let r = 1; r <= rowLimit; r++) {
        const rowObj = ws.getRow(r);
        const arr: string[] = [];
        let hasData = false;
        for (let c = 1; c <= colLimit; c++) {
          const text = excelCellToString(rowObj.getCell(c).value).trim();
          if (text) hasData = true;
          arr.push(text);
        }
        matrix.push(hasData ? arr : []);
      }
      sheets.push(detectSheetStructure(ws.name, matrix));
    });
  } else if (ext === 'xls') {
    const wb = XLSX.read(buffer, {
      type: 'buffer',
      cellDates: true,
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      WTF: false,
      sheetRows: MAX_ROWS_PER_SHEET,
    });
    for (const sheetName of wb.SheetNames) {
      const cleanSheetName = safeKey(sheetName) || 'Sheet1';
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        raw: false,
        defval: '',
        blankrows: true,
      });
      const matrix: string[][] = aoa.slice(0, MAX_ROWS_PER_SHEET).map((rawRow) => {
        if (!Array.isArray(rawRow)) return [];
        return rawRow.slice(0, 120).map((cell) => {
          if (cell instanceof Date) {
            return Number.isNaN(cell.getTime()) ? '' : cell.toISOString().slice(0, 10);
          }
          return cell == null ? '' : String(cell).trim();
        });
      });
      sheets.push(detectSheetStructure(cleanSheetName, matrix));
    }
  }

  const allColsMap = new Map<string, DetectedColumnInfo>();
  let totalRows = 0;
  for (const s of sheets) {
    totalRows += s.dataRowCount;
    for (const c of s.columns) {
      if (!allColsMap.has(c.colKey)) {
        allColsMap.set(c.colKey, c);
      }
    }
  }

  return {
    fileExt: ext,
    sheets,
    allColumns: Array.from(allColsMap.values()),
    totalRows,
  };
}

export function autoMapColumns(
  datasetType: DatasetType,
  columns: DetectedColumnInfo[],
  isOhbPositionalLayout: boolean
): {
  mapping: Record<string, string>;
  matchedHeaders: Record<string, string>;
  unrecognizedColumns: Array<{ colKey: string; label: string; sampleValues: string[] }>;
  missingRequiredFields: string[];
} {
  const def = DATASET_DEFINITIONS[datasetType];
  const mapping: Record<string, string> = {};
  const matchedHeaders: Record<string, string> = {};
  const usedCols = new Set<string>();

  // 1. Header alias matching (priority over positional fallback)
  for (const field of def.fields) {
    const candidateTokens = new Set([
      normalizeHeaderToken(field.key),
      normalizeHeaderToken(field.label),
      ...field.aliases.map(normalizeHeaderToken),
    ]);

    let bestCol: DetectedColumnInfo | undefined;
    for (const col of columns) {
      if (usedCols.has(col.colKey)) continue;
      const normLabel = normalizeHeaderToken(col.label);
      if (!normLabel) continue;
      if (candidateTokens.has(normLabel)) {
        bestCol = col;
        break;
      }
    }
    if (!bestCol) {
      // Partial token match for multi-row/combined header labels (e.g., "nOPV2 / Vials Used")
      for (const col of columns) {
        if (usedCols.has(col.colKey)) continue;
        const normLabel = normalizeHeaderToken(col.label);
        if (!normLabel) continue;
        for (const alias of field.aliases) {
          const normAlias = normalizeHeaderToken(alias);
          if (normAlias.length >= 4 && normLabel.includes(normAlias)) {
            bestCol = col;
            break;
          }
        }
        if (bestCol) break;
      }
    }

    if (bestCol) {
      mapping[field.key] = bestCol.colKey;
      matchedHeaders[field.key] = bestCol.label;
      usedCols.add(bestCol.colKey);
    }
  }

  // 2. Positional fallback for OHB Round 1 workbooks if header match missed columns
  if (isOhbPositionalLayout || datasetType === 'COMBINED_DAILY_WORKBOOK') {
    const colSet = new Set(columns.map((c) => c.colKey));
    for (const field of def.fields) {
      if (mapping[field.key]) continue;
      if (field.positionalFallback && colSet.has(field.positionalFallback) && !usedCols.has(field.positionalFallback)) {
        const colInfo = columns.find((c) => c.colKey === field.positionalFallback);
        if (colInfo) {
          mapping[field.key] = colInfo.colKey;
          matchedHeaders[field.key] = `${colInfo.label} (OHB Layout)`;
          usedCols.add(colInfo.colKey);
        }
      }
    }
  }

  const unrecognizedColumns = columns
    .filter((c) => !usedCols.has(c.colKey))
    .map((c) => ({ colKey: c.colKey, label: c.label, sampleValues: c.sampleValues }));

  const missingRequiredFields = def.fields
    .filter((f) => f.required && !mapping[f.key])
    .map((f) => f.label);

  return { mapping, matchedHeaders, unrecognizedColumns, missingRequiredFields };
}

export function detectBestDatasetType(columns: DetectedColumnInfo[], isOhbPositionalLayout: boolean): DatasetType {
  if (isOhbPositionalLayout && columns.length >= 25) return 'COMBINED_DAILY_WORKBOOK';
  const labels = columns.map((c) => normalizeHeaderToken(c.label)).join(' ');
  if (labels.includes('nopv2') && labels.includes('bopv')) return 'COMBINED_DAILY_WORKBOOK';
  if (labels.includes('vaccine_type') && (labels.includes('vials_used') || labels.includes('vials_received'))) {
    return 'VACCINE_UTILIZATION';
  }
  if (labels.includes('accessibility_status') || labels.includes('unreached_population')) {
    return 'SURVEILLANCE_SECURITY';
  }
  if (labels.includes('zd_identified') || labels.includes('zero_dose_identified') || labels.includes('uv_identified')) {
    return 'ZERO_DOSE_MISSED';
  }
  if (labels.includes('teams_deployed') || labels.includes('teams_reported')) {
    return 'TEAM_REPORTING';
  }
  if (labels.includes('target_0_11m') || labels.includes('daily_target_override')) {
    return 'REGIONAL_ZONAL_WOREDA_SUMMARY';
  }
  return 'VACCINATION_COVERAGE';
}

export function normalizeGeoNameForLookup(raw: string): string {
  return normalizeGeoKey(raw);
}
