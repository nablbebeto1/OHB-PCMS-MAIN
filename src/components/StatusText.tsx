import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, Lock, ShieldAlert, XCircle } from 'lucide-react';

export function ReportStatusText({ status }: { status: string }) {
  switch (status) {
    case 'APPROVED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#485EA9]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#3A99CF]" />
          <span>Approved</span>
        </span>
      );
    case 'SUBMITTED':
    case 'UNDER_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#3A99CF]">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>{status === 'SUBMITTED' ? 'Submitted' : 'Under Review'}</span>
        </span>
      );
    case 'RETURNED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#D29441]">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          <span>Returned</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
          <Lock className="h-3.5 w-3.5 shrink-0 opacity-60" />
          <span>Draft</span>
        </span>
      );
  }
}

export function AccessibilityStatusText({ status }: { status: string }) {
  switch (status) {
    case 'ACCESSIBLE':
    case 'ACCESS_RESTORED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#485EA9]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#3A99CF]" />
          <span>{status === 'ACCESS_RESTORED' ? 'Access Restored' : 'Accessible'}</span>
        </span>
      );
    case 'PARTIALLY_ACCESSIBLE':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D29441]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>Partially Accessible</span>
        </span>
      );
    case 'INACCESSIBLE':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#D29441]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>Inaccessible</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#3A99CF]">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>Under Assessment</span>
        </span>
      );
  }
}
