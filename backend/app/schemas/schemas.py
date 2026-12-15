from typing import Any, Dict, List, Optional
from pydantic import BaseModel, EmailStr, Field


class BootstrapAdminRequest(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=160)
    phone_number: Optional[str] = None
    password: str = Field(min_length=10, max_length=128)


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=10, max_length=128)


class ResetPasswordTokenRequest(BaseModel):
    token: str
    new_password: str = Field(min_length=10, max_length=128)


class GeoAssignmentInput(BaseModel):
    scope_level: str
    region_id: Optional[int] = None
    zone_id: Optional[int] = None
    woreda_id: Optional[int] = None
    settlement_id: Optional[int] = None
    is_primary: Optional[bool] = True


class UserCreateRequest(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=160)
    phone_number: Optional[str] = None
    password: str = Field(min_length=10, max_length=128)
    role_code: str
    must_change_password: Optional[bool] = True
    geographical_assignments: List[GeoAssignmentInput] = Field(default_factory=list)


class UserUpdateRequest(BaseModel):
    full_name: Optional[str] = None
    email: Optional[EmailStr] = None
    phone_number: Optional[str] = None
    role_code: Optional[str] = None
    geographical_assignments: Optional[List[GeoAssignmentInput]] = None


class DailyReportInput(BaseModel):
    campaign_id: int
    campaign_day_id: int
    woreda_id: int
    settlement_id: Optional[int] = None
    report_scope: str = "WOREDA"
    remarks: Optional[str] = None
    vaccination: Dict[str, int] = Field(default_factory=dict)
    vaccines: List[Dict[str, Any]] = Field(default_factory=list)
    afp_alerts: int = 0
    aefi_alerts: int = 0
    zero_dose_identified: int = 0
    zero_dose_vaccinated: int = 0
    under_vaccinated_identified: int = 0
    under_vaccinated_vaccinated: int = 0
    teams_deployed: int = 0
    teams_expected_to_report: int = 0
    teams_reported: int = 0
    households_visited: int = 0
    caregivers_group_discussions: int = 0
    caregivers_home_ipc: int = 0


class RejectionInput(BaseModel):
    reason: str = Field(min_length=3)


class CorrectionRequestInput(BaseModel):
    reason: str = Field(min_length=5)
    proposed_changes: Dict[str, Any]


class CorrectionResolveInput(BaseModel):
    decision: str  # APPROVED | REJECTED
    comment: Optional[str] = None


class VaccineTransactionInput(BaseModel):
    campaign_id: int
    campaign_day_id: Optional[int] = None
    woreda_id: int
    vaccine_type: str
    txn_type: str
    vials_delta: int
    batch_number: Optional[str] = None
    expiry_date: Optional[str] = None
    vvm_stage: Optional[int] = None
    reference_note: Optional[str] = None


class SecurityAreaUpdateInput(BaseModel):
    accessibility_status: str
    unreached_population: int = Field(ge=0)
    security_classification: Optional[str] = None
    operational_remarks: Optional[str] = None
    responsible_officer_name: Optional[str] = None


class SurveillanceCreateInput(BaseModel):
    campaign_id: int
    campaign_day_id: Optional[int] = None
    woreda_id: int
    settlement_id: Optional[int] = None
    alert_type: str
    alert_count: int = Field(default=1, ge=0)
    reporting_date: str
    status: str = "OPEN"
    follow_up_notes: Optional[str] = None
    responsible_officer_name: Optional[str] = None
    remarks: Optional[str] = None
    sensitive_case_details: Dict[str, Any] = Field(default_factory=dict)


class ZeroDoseCreateInput(BaseModel):
    campaign_id: int
    campaign_day_id: Optional[int] = None
    woreda_id: int
    settlement_id: Optional[int] = None
    record_kind: str = "ZERO_DOSE"  # ZERO_DOSE | UNDER_VACCINATED
    identified_count: int = Field(ge=0)
    linked_count: int = Field(ge=0)
    vaccinated_count: int = Field(ge=0)
    unique_child_code: Optional[str] = None
    follow_up_notes: Optional[str] = None
