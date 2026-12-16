import React, { useState } from 'react';
import { Info } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useBranding } from '../context/BrandingContext.tsx';
import { LANGUAGE_LABELS, type LanguageCode } from '../i18n/translations.ts';
import { apiRequest, ApiError } from '../lib/api.ts';

export function LoginPage() {
  const { needsInitialAdminSetup, login, bootstrapAdmin, language, setLanguage, t } = useAuth();
  const { branding, assets, getLogoUrl } = useBranding();
  const [mode, setMode] = useState<'login' | 'reset'>('login');

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Bootstrap Super Admin fields
  const [adminUsername, setAdminUsername] = useState('ohb_superadmin');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminFullName, setAdminFullName] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');

  // Reset token fields
  const [resetToken, setResetToken] = useState('');
  const [resetNewPass, setResetNewPass] = useState('');
  const [resetEmailIdentifier, setResetEmailIdentifier] = useState('');

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('resetToken');
    if (token) {
      setMode('reset');
      setResetToken(token);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(identifier, password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBootstrap(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (adminPassword.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }
    if (adminPassword !== adminConfirm) {
      setError('Password confirmation does not match.');
      return;
    }
    setSubmitting(true);
    try {
      await bootstrapAdmin({
        username: adminUsername.trim(),
        email: adminEmail.trim(),
        fullName: adminFullName.trim(),
        password: adminPassword,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Initial setup failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetWithToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (resetNewPass.length < 10) {
      setError('New password must be at least 10 characters long.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest('/auth/reset-password-with-token', {
        method: 'POST',
        body: JSON.stringify({ resetToken, newPassword: resetNewPass }),
      });
      setSuccessMsg('Password updated successfully. You may now sign in.');
      setResetToken('');
      setResetNewPass('');
      setMode('login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRequestResetEmail(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/auth/request-password-reset', {
        method: 'POST',
        body: JSON.stringify({ identifier: resetEmailIdentifier.trim() }),
      });
      setSuccessMsg(res.message);
      setResetEmailIdentifier('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to request password reset email.');
    } finally {
      setSubmitting(false);
    }
  }

  const loginBgUrl = assets.login_background?.url;
  const loginLogoUrl = getLogoUrl('login_logo');
  const radiusPx = branding.borderRadiusPx ?? 8;

  return (
    <div
      className="min-h-screen flex flex-col justify-between px-4 py-8 relative"
      style={{
        backgroundColor: branding.dashboardBg,
        color: branding.textPrimary,
        backgroundImage: loginBgUrl
          ? `linear-gradient(rgba(245, 247, 250, 0.88), rgba(245, 247, 250, 0.92)), url(${loginBgUrl})`
          : undefined,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }}
    >
      <div className="max-w-md w-full mx-auto flex items-center justify-end gap-2">

        <div
          className="inline-flex border p-0.5 text-xs shadow-xs"
          style={{
            backgroundColor: branding.cardBg,
            borderColor: branding.cardBorderColor,
            borderRadius: `${Math.min(radiusPx, 6)}px`,
          }}
        >
          {(['en', 'om', 'am'] as LanguageCode[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setLanguage(code)}
              className="px-2.5 py-1 rounded transition-colors whitespace-nowrap"
              style={
                language === code
                  ? { backgroundColor: branding.secondaryColor, color: '#FFFFFF', fontWeight: 700 }
                  : { color: branding.textSecondary }
              }
            >
              {LANGUAGE_LABELS[code]}
            </button>
          ))}
        </div>
      </div>

      <div
        className="max-w-md w-full mx-auto border overflow-hidden shadow-sm my-4"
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

        <div className="p-8">
          <div className="flex items-center gap-4 pb-5 border-b" style={{ borderColor: branding.cardBorderColor }}>
            <img
              src={loginLogoUrl}
              alt={`${branding.organizationName} Logo`}
              onError={(e) => {
                if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                  e.currentTarget.src = '/assets/ohb-logo.svg';
                }
              }}
              style={{ maxHeight: `${Math.max(40, Math.min(72, branding.logoMaxHeightPx + 14))}px` }}
              className="w-auto max-w-[76px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight truncate" style={{ color: branding.secondaryColor }}>
                {branding.systemName || t('appName')}
              </h1>
              <p className="text-xs leading-snug mt-0.5" style={{ color: branding.textSecondary }}>
                {branding.loginSubtitle || branding.fullName || t('appFullTitle')}
              </p>
            </div>
          </div>

          {branding.loginAnnouncement && (
            <div
              className="mt-4 p-3 border text-xs flex items-start gap-2"
              style={{
                borderColor: branding.primaryColor,
                backgroundColor: `${branding.primaryColor}14`,
                borderRadius: `${Math.min(radiusPx, 6)}px`,
                color: branding.textPrimary,
              }}
            >
              <Info className="h-4 w-4 shrink-0 mt-0.5" style={{ color: branding.secondaryColor }} />
              <span>{branding.loginAnnouncement}</span>
            </div>
          )}

          {error && (
            <div
              className="mt-5 p-3 border rounded text-xs font-medium"
              style={{
                borderColor: branding.accentColor,
                backgroundColor: `${branding.accentColor}1A`,
                color: branding.textPrimary,
              }}
              role="alert"
            >
              {error}
            </div>
          )}
          {successMsg && (
            <div
              className="mt-5 p-3 border rounded text-xs font-medium"
              style={{
                borderColor: branding.primaryColor,
                backgroundColor: `${branding.primaryColor}1A`,
                color: branding.secondaryColor,
              }}
            >
              {successMsg}
            </div>
          )}

          {needsInitialAdminSetup ? (
            <form onSubmit={handleBootstrap} className="mt-6 space-y-4">
              <div>
                <h2 className="text-base font-bold" style={{ color: branding.secondaryColor }}>
                  {t('initialSetupTitle')}
                </h2>
                <p className="text-xs mt-1" style={{ color: branding.textSecondary }}>
                  {t('initialSetupDesc')}
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  placeholder="Dr. Tolosa Regassa"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
                <input
                  type="text"
                  required
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Official Email</label>
                <input
                  type="email"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@ohb.gov.et"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password (min 10 characters)</label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Password</label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={adminConfirm}
                  onChange={(e) => setAdminConfirm(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-bold rounded transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{ backgroundColor: branding.buttonBg, color: branding.buttonTextColor }}
              >
                {submitting ? 'Creating Account...' : t('createAdminAccount')}
              </button>
            </form>
          ) : (
            <div className="mt-5">
              {branding.loginWelcomeHeading && (
                <div className="mb-3">
                  <h2 className="text-sm font-bold" style={{ color: branding.textPrimary }}>
                    {branding.loginWelcomeHeading}
                  </h2>
                  {branding.loginDescription && (
                    <p className="text-[11px] mt-1 leading-relaxed" style={{ color: branding.textSecondary }}>
                      {branding.loginDescription}
                    </p>
                  )}
                </div>
              )}

              <div className="flex border-b border-slate-200 mb-5 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="pb-2.5 pr-4 border-b-2 transition-colors"
                  style={
                    mode === 'login'
                      ? { borderColor: branding.secondaryColor, color: branding.secondaryColor }
                      : { borderColor: 'transparent', color: branding.textSecondary }
                  }
                >
                  {t('signIn')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setError(null);
                  }}
                  className="pb-2.5 px-4 border-b-2 transition-colors"
                  style={
                    mode === 'reset'
                      ? { borderColor: branding.secondaryColor, color: branding.secondaryColor }
                      : { borderColor: 'transparent', color: branding.textSecondary }
                  }
                >
                  {t('resetWithToken')}
                </button>
              </div>

              {mode === 'login' ? (
                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">{t('usernameOrEmail')}</label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      autoComplete="username"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">{t('password')}</label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 px-4 text-sm font-bold rounded transition-opacity hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: branding.buttonBg, color: branding.buttonTextColor }}
                  >
                    {submitting ? 'Signing in...' : t('signIn')}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleResetWithToken} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Administrator-Issued Reset Token
                    </label>
                    <input
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      New Password (min 10 chars)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={10}
                      value={resetNewPass}
                      onChange={(e) => setResetNewPass(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 px-4 text-sm font-bold rounded transition-opacity hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: branding.primaryColor, color: branding.buttonTextColor }}
                  >
                    {submitting ? 'Resetting...' : t('resetWithToken')}
                  </button>
                </form>
              )}

              {mode === 'reset' && (
                <form onSubmit={handleRequestResetEmail} className="mt-5 pt-4 border-t border-slate-200 space-y-3">
                  <div className="text-xs font-bold" style={{ color: branding.secondaryColor }}>
                    {t('requestResetLink')}
                  </div>
                  <p className="text-[11px] text-slate-600">
                    If SMTP email delivery is configured, enter your username or official email to receive a reset link.
                  </p>
                  <input
                    type="text"
                    required
                    value={resetEmailIdentifier}
                    onChange={(e) => setResetEmailIdentifier(e.target.value)}
                    placeholder={t('usernameOrEmail')}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2 px-3 border text-xs font-bold rounded transition-colors disabled:opacity-50"
                    style={{ borderColor: branding.secondaryColor, color: branding.secondaryColor }}
                  >
                    {submitting ? 'Sending...' : t('requestResetLink')}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="text-center text-xs" style={{ color: branding.footerTextColor }}>
        {branding.loginFooterText || branding.footerText || t('ohbFooter')}
      </footer>
    </div>
  );
}
