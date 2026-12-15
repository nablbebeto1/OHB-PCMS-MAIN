import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { LANGUAGE_LABELS, type LanguageCode } from '../i18n/translations.ts';
import { apiRequest, ApiError } from '../lib/api.ts';

export function LoginPage() {
  const { needsInitialAdminSetup, login, bootstrapAdmin, language, setLanguage, t } = useAuth();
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

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-between px-4 py-8">
      <div className="max-w-md w-full mx-auto flex justify-end">
        <div className="inline-flex border border-slate-200 bg-white rounded-md p-0.5 text-xs shadow-xs">
          {(['en', 'om', 'am'] as LanguageCode[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setLanguage(code)}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                language === code
                  ? 'bg-[#485EA9] text-white font-bold'
                  : 'text-slate-600 hover:text-[#485EA9]'
              }`}
            >
              {LANGUAGE_LABELS[code]}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-md w-full mx-auto bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
        <div className="h-1.5 w-full bg-[#485EA9] flex">
          <div className="w-1/2 bg-[#485EA9]" />
          <div className="w-1/3 bg-[#3A99CF]" />
          <div className="w-1/6 bg-[#D29441]" />
        </div>

        <div className="p-8">
          <div className="flex items-center gap-4 pb-6 border-b border-slate-200">
            <img
              src="/assets/ohb-logo.svg"
              alt="Oromia Health Bureau Logo"
              className="h-14 w-14 object-contain shrink-0"
            />
            <div>
              <h1 className="text-lg font-bold text-[#485EA9] tracking-tight">{t('appName')}</h1>
              <p className="text-xs text-slate-600 leading-snug mt-0.5">{t('appFullTitle')}</p>
            </div>
          </div>

          {error && (
            <div
              className="mt-5 p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900 font-medium"
              role="alert"
            >
              {error}
            </div>
          )}
          {successMsg && (
            <div className="mt-5 p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">
              {successMsg}
            </div>
          )}

          {needsInitialAdminSetup ? (
            <form onSubmit={handleBootstrap} className="mt-6 space-y-4">
              <div>
                <h2 className="text-base font-bold text-[#485EA9]">{t('initialSetupTitle')}</h2>
                <p className="text-xs text-slate-600 mt-1">{t('initialSetupDesc')}</p>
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
                className="w-full py-2.5 px-4 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-sm font-bold rounded transition-colors disabled:opacity-50"
              >
                {submitting ? 'Creating Account...' : t('createAdminAccount')}
              </button>
            </form>
          ) : (
            <div className="mt-6">
              <div className="flex border-b border-slate-200 mb-5 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`pb-2.5 pr-4 border-b-2 transition-colors ${
                    mode === 'login'
                      ? 'border-[#485EA9] text-[#485EA9]'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t('signIn')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setError(null);
                  }}
                  className={`pb-2.5 px-4 border-b-2 transition-colors ${
                    mode === 'reset'
                      ? 'border-[#485EA9] text-[#485EA9]'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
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
                    className="w-full py-2.5 px-4 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-sm font-bold rounded transition-colors disabled:opacity-50"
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
                    className="w-full py-2.5 px-4 bg-[#3A99CF] hover:bg-[#485EA9] text-white text-sm font-bold rounded transition-colors disabled:opacity-50"
                  >
                    {submitting ? 'Resetting...' : t('resetWithToken')}
                  </button>
                </form>
              )}

              {mode === 'reset' && (
                <form onSubmit={handleRequestResetEmail} className="mt-5 pt-4 border-t border-slate-200 space-y-3">
                  <div className="text-xs font-bold text-[#485EA9]">{t('requestResetLink')}</div>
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
                    className="w-full py-2 px-3 border border-[#485EA9] text-[#485EA9] hover:bg-[#485EA9] hover:text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                  >
                    {submitting ? 'Sending...' : t('requestResetLink')}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="text-center text-xs text-slate-600">
        {t('ohbFooter')}
      </footer>
    </div>
  );
}
