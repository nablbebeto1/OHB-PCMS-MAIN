import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Mail, MapPin, ShieldCheck } from 'lucide-react';
import { useBranding } from '../context/BrandingContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';

interface ActivationAccountPreview {
  fullName: string;
  email: string;
  username: string;
  roleCode: string;
  roleName: string;
  expiresAt: string;
  assignments: Array<{
    scope_level: string;
    region_name: string | null;
    zone_name: string | null;
    administration?: string | null;
    administration_full_name?: string | null;
    woreda_name: string | null;
    settlement_name: string | null;
  }>;
}

export function ActivateAccountPage() {
  const { branding, assets, getLogoUrl } = useBranding();
  const [token, setToken] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [account, setAccount] = useState<ActivationAccountPreview | null>(null);
  const [tokenStatus, setTokenStatus] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [activatedResult, setActivatedResult] = useState<{ username: string; message: string } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('token') || '').trim();
    setToken(raw);

    if (!raw) {
      setTokenStatus('INVALID');
      setTokenError('No account activation token was found in this URL.');
      setLoading(false);
      return;
    }

    let active = true;
    apiRequest<{ valid: boolean; account: ActivationAccountPreview }>(
      `/auth/activate-account/preview?token=${encodeURIComponent(raw)}`
    )
      .then((res) => {
        if (!active) return;
        setAccount(res.account);
        setUsername(res.account.username);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError) {
          const errData = err.data as { status?: string } | undefined;
          setTokenStatus(errData?.status || 'INVALID');
          setTokenError(err.message);
        } else {
          setTokenStatus('INVALID');
          setTokenError('Unable to verify activation link.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const rules = [
    { label: 'At least 10 characters', ok: password.length >= 10 },
    { label: 'Uppercase letter (A–Z)', ok: /[A-Z]/.test(password) },
    { label: 'Lowercase letter (a–z)', ok: /[a-z]/.test(password) },
    { label: 'Number (0–9)', ok: /[0-9]/.test(password) },
    { label: 'Special character (!@#$...)', ok: /[^A-Za-z0-9]/.test(password) },
    { label: 'Passwords match', ok: password.length > 0 && password === confirmPassword },
  ];
  const policySatisfied = rules.every((r) => r.ok) && /^[a-zA-Z0-9_.-]{3,40}$/.test(username.trim());

  async function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (!policySatisfied) {
      setSubmitError('Please satisfy all username and password security requirements before activating your account.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; username: string; message: string }>('/auth/activate-account', {
        method: 'POST',
        body: JSON.stringify({
          token,
          username: username.trim(),
          password,
          confirmPassword,
        }),
      });
      setActivatedResult({ username: res.username, message: res.message });
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : 'Account activation failed.');
    } finally {
      setSubmitting(false);
    }
  }

  function formatScopeLabel(a: ActivationAccountPreview['assignments'][number]): string {
    if (a.scope_level === 'NATIONAL') return 'National / Regional (All Oromia)';
    if (a.scope_level === 'SETTLEMENT') return `Settlement: ${a.settlement_name || ''} (${a.woreda_name || ''}, ${a.zone_name || ''})`;
    if (a.scope_level === 'WOREDA') {
      const parent = [a.administration_full_name || a.administration, a.zone_name].filter(Boolean).join(', ');
      return `Woreda: ${a.woreda_name || ''}${parent ? ` (${parent})` : ''}`;
    }
    if (a.scope_level === 'ADMINISTRATION') {
      const adm = a.administration_full_name || a.administration || '';
      return `Administration: ${adm}${a.zone_name ? ` (${a.zone_name})` : ''}`;
    }
    if (a.scope_level === 'ZONE') return `Zone / Town / City: ${a.zone_name || ''}`;
    return `Region: ${a.region_name || 'Oromia'}`;
  }

  const loginBgUrl = assets.login_background?.url;
  const loginLogoUrl = getLogoUrl('login_logo');
  const radiusPx = branding.borderRadiusPx ?? 8;

  return (
    <div
      className="min-h-screen flex flex-col justify-between px-4 py-8"
      style={{
        backgroundColor: branding.dashboardBg,
        color: branding.textPrimary,
        backgroundImage: loginBgUrl
          ? `linear-gradient(rgba(245, 247, 250, 0.90), rgba(245, 247, 250, 0.94)), url(${loginBgUrl})`
          : undefined,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }}
    >
      <div className="max-w-lg w-full mx-auto text-right">
        <a
          href="/"
          className="text-xs font-bold underline"
          style={{ color: branding.secondaryColor }}
        >
          Return to OHB-PCMS Sign In
        </a>
      </div>

      <div
        className="max-w-lg w-full mx-auto border overflow-hidden shadow-sm my-4"
        style={{
          backgroundColor: branding.cardBg,
          borderColor: branding.cardBorderColor,
          borderRadius: `${radiusPx}px`,
        }}
      >
        <div className="h-1.5 w-full flex">
          <div className="w-1/2" style={{ backgroundColor: branding.secondaryColor }} />
          <div className="w-1/3" style={{ backgroundColor: branding.primaryColor }} />
          <div className="w-1/6" style={{ backgroundColor: branding.accentColor }} />
        </div>

        <div className="p-7 sm:p-8 space-y-5">
          {/* Official Header */}
          <div className="flex items-center gap-4 pb-4 border-b" style={{ borderColor: branding.cardBorderColor }}>
            <img
              src={loginLogoUrl}
              alt={`${branding.organizationName} Logo`}
              onError={(e) => {
                if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                  e.currentTarget.src = '/assets/ohb-logo.svg';
                }
              }}
              style={{ maxHeight: `${Math.max(40, Math.min(72, branding.logoMaxHeightPx + 12))}px` }}
              className="w-auto max-w-[72px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight" style={{ color: branding.secondaryColor }}>
                {branding.systemName || 'OHB-PCMS'} · Account Activation
              </h1>
              <p className="text-xs leading-snug mt-0.5" style={{ color: branding.textSecondary }}>
                {branding.fullName || 'Oromia Health Bureau · Polio Campaign Management System'}
              </p>
            </div>
          </div>

          {loading ? (
            <div className="space-y-3 py-6">
              <div className="h-4 bg-slate-100 rounded animate-pulse w-3/4" />
              <div className="h-16 bg-slate-100 rounded animate-pulse" />
              <div className="h-10 bg-slate-100 rounded animate-pulse" />
            </div>
          ) : activatedResult ? (
            <div className="space-y-4 py-2">
              <div className="p-4 rounded border border-[#3A99CF] bg-[#3A99CF]/10 flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-[#485EA9] shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <div className="font-bold text-sm text-[#485EA9]">Account Activated Successfully</div>
                  <p className="text-slate-700">{activatedResult.message}</p>
                  <p className="text-slate-600">
                    Your active username is <strong className="font-mono text-slate-900">{activatedResult.username}</strong>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  window.location.href = '/';
                }}
                className="w-full py-2.5 px-4 text-sm font-bold rounded text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: branding.secondaryColor }}
              >
                Proceed to Sign In
              </button>
            </div>
          ) : tokenError || !account ? (
            <div className="space-y-4 py-2">
              <div className="p-4 rounded border border-[#D29441] bg-[#D29441]/10 flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-[#D29441] shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <div className="font-bold text-sm text-slate-900">
                    {tokenStatus === 'EXPIRED'
                      ? 'Invitation Link Expired'
                      : tokenStatus === 'REVOKED'
                      ? 'Invitation Revoked'
                      : tokenStatus === 'ACTIVATED'
                      ? 'Account Already Activated'
                      : 'Invalid Activation Link'}
                  </div>
                  <p className="text-slate-700">{tokenError || 'This invitation link is not valid.'}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  window.location.href = '/';
                }}
                className="w-full py-2.5 px-4 text-sm font-bold rounded border border-slate-300 text-slate-700 hover:border-[#485EA9] hover:text-[#485EA9]"
              >
                Go to Sign In Page
              </button>
            </div>
          ) : (
            <form onSubmit={handleActivate} className="space-y-4">
              {/* Invited Account Summary */}
              <div className="bg-[#F5F7FA] border border-slate-200 rounded-md p-3.5 text-xs space-y-2">
                <div className="font-bold text-[#485EA9] uppercase tracking-wide text-[11px]">
                  Verified Account Invitation
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <span className="text-slate-500">Full Name:</span>{' '}
                    <strong className="text-slate-900">{account.fullName}</strong>
                  </div>
                  <div className="flex items-center gap-1">
                    <Mail className="h-3 w-3 text-[#3A99CF] shrink-0" />
                    <span className="text-slate-900 font-mono truncate">{account.email}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <ShieldCheck className="h-3 w-3 text-[#485EA9] shrink-0" />
                    <strong className="text-slate-900">{account.roleName}</strong>
                  </div>
                  <div className="text-slate-500">
                    Expires: <strong className="text-slate-700">{new Date(account.expiresAt).toLocaleString()}</strong>
                  </div>
                </div>
                <div className="flex items-start gap-1.5 pt-1 border-t border-slate-200 text-slate-700">
                  <MapPin className="h-3.5 w-3.5 text-[#3A99CF] shrink-0 mt-0.5" />
                  <span>
                    {account.assignments.length === 0
                      ? 'Oromia Regional Scope'
                      : account.assignments.map(formatScopeLabel).join('; ')}
                  </span>
                </div>
              </div>

              {submitError && (
                <div className="p-3 border border-[#D29441] bg-[#D29441]/10 rounded text-xs font-medium text-slate-900" role="alert">
                  {submitError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Confirm or Customize Username</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  pattern="[a-zA-Z0-9_.\-]{3,40}"
                  title="3-40 characters using letters, numbers, dots, underscores, or hyphens"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Create Your Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    className="w-full px-3 py-2 pr-9 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Confirm Password</label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded p-3 text-[11px] space-y-1.5">
                <div className="font-bold text-slate-700 flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 text-[#485EA9]" />
                  <span>Password Security Policy</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {rules.map((r) => (
                    <div key={r.label} className={`flex items-center gap-1.5 ${r.ok ? 'text-[#3A99CF] font-bold' : 'text-slate-500'}`}>
                      <span>{r.ok ? '✓' : '○'}</span>
                      <span>{r.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !policySatisfied}
                className="w-full py-2.5 px-4 text-sm font-bold rounded inline-flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: branding.secondaryColor, color: branding.buttonTextColor }}
              >
                <KeyRound className="h-4 w-4" />
                <span>{submitting ? 'Activating Account...' : 'Activate Account & Save Password'}</span>
              </button>
            </form>
          )}
        </div>
      </div>

      <footer className="text-center text-xs" style={{ color: branding.footerTextColor }}>
        {branding.loginFooterText || branding.footerText || 'Oromia Health Bureau · Polio Eradication & SIA Operations'}
      </footer>
    </div>
  );
}
