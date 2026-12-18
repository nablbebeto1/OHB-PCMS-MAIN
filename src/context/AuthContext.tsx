import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setAccessToken } from '../lib/api.ts';
import { translate, type LanguageCode } from '../i18n/translations.ts';

export interface GeoAssignment {
  id: number;
  scope_level: string;
  region_id: number | null;
  zone_id: number | null;
  woreda_id: number | null;
  settlement_id: number | null;
  region_name: string | null;
  zone_name: string | null;
  woreda_name: string | null;
  settlement_name: string | null;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  fullName: string;
  phoneNumber?: string | null;
  roleCode: string;
  roleName: string;
  isReadOnly: boolean;
  mustChangePassword?: boolean;
  permissions: string[];
  visibleSettings?: string[];
  assignments: GeoAssignment[];
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  needsInitialAdminSetup: boolean;
  language: LanguageCode;
  setLanguage: (lang: LanguageCode) => void;
  t: (key: string) => string;
  hasPermission: (perm: string) => boolean;
  canViewSetting: (sectionKey: string) => boolean;
  login: (identifier: string, password: string) => Promise<void>;
  bootstrapAdmin: (payload: { username: string; email: string; fullName: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsInitialAdminSetup, setNeedsInitialAdminSetup] = useState(false);
  const [language, setLanguageState] = useState<LanguageCode>('en');

  const setLanguage = useCallback((lang: LanguageCode) => {
    setLanguageState(lang);
    document.documentElement.lang = lang;
  }, []);

  const t = useCallback((key: string) => translate(language, key), [language]);

  const initAuth = useCallback(async () => {
    setLoading(true);
    try {
      const boot = await apiRequest<{ needsInitialAdminSetup: boolean }>('/auth/bootstrap-status');
      setNeedsInitialAdminSetup(boot.needsInitialAdminSetup);
      if (!boot.needsInitialAdminSetup) {
        try {
          const refreshed = await apiRequest<{ accessToken: string; user: AuthUser }>('/auth/refresh', {
            method: 'POST',
          });
          setAccessToken(refreshed.accessToken);
          setUser(refreshed.user);
        } catch {
          setAccessToken(null);
          setUser(null);
        }
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    initAuth();
  }, [initAuth]);

  const login = useCallback(async (identifier: string, password: string) => {
    const res = await apiRequest<{ accessToken: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    });
    setAccessToken(res.accessToken);
    setUser(res.user);
    setNeedsInitialAdminSetup(false);
  }, []);

  const bootstrapAdmin = useCallback(
    async (payload: { username: string; email: string; fullName: string; password: string }) => {
      const res = await apiRequest<{ accessToken: string; user: AuthUser }>('/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAccessToken(res.accessToken);
      setUser(res.user);
      setNeedsInitialAdminSetup(false);
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      setAccessToken(null);
      setUser(null);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const res = await apiRequest<{ accessToken: string; user: AuthUser }>('/auth/refresh', { method: 'POST' });
    setAccessToken(res.accessToken);
    setUser(res.user);
  }, []);

  const userPermissions = user?.permissions;
  const userRoleCode = user?.roleCode;
  const userVisibleSettings = user?.visibleSettings;

  const hasPermission = useCallback(
    (perm: string) => Boolean(userPermissions?.includes(perm)),
    [userPermissions]
  );

  const canViewSetting = useCallback(
    (sectionKey: string) => {
      if (!userRoleCode) return false;
      if (userRoleCode === 'SUPER_ADMIN') return true;
      if (!userVisibleSettings) return true;
      return userVisibleSettings.includes(sectionKey);
    },
    [userRoleCode, userVisibleSettings]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        needsInitialAdminSetup,
        language,
        setLanguage,
        t,
        hasPermission,
        canViewSetting,
        login,
        bootstrapAdmin,
        logout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
