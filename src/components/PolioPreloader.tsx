import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, ShieldCheck, X } from 'lucide-react';
import {
  type BrandingSettings,
  type PreloaderConfig,
  useBranding,
} from '../context/BrandingContext.tsx';

interface PolioPreloaderProps {
  onComplete?: () => void;
  isPreview?: boolean;
  previewPreloader?: PreloaderConfig;
  previewBranding?: BrandingSettings;
  onClosePreview?: () => void;
}

type StoryStage = 1 | 2 | 3 | 4 | 5;

function InlineFallbackSeal({ primary, secondary, accent }: { primary: string; secondary: string; accent: string }) {
  return (
    <svg viewBox="0 0 120 120" className="w-full h-full" role="img" aria-label="Oromia Health Bureau Emblem">
      <circle cx="60" cy="60" r="55" fill="#FFFFFF" stroke={secondary} strokeWidth="4" />
      <circle cx="60" cy="60" r="48" fill="none" stroke={primary} strokeWidth="1.5" />
      <path d="M 18 60 A 42 42 0 0 1 102 60" fill="none" stroke={accent} strokeWidth="3" strokeLinecap="round" />
      <path
        d="M 60 22 L 84 31 V 55 C 84 71 73 83 60 89 C 47 83 36 71 36 55 V 31 Z"
        fill="#FFFFFF"
        stroke={secondary}
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <rect x="55" y="34" width="10" height="36" rx="1.5" fill={primary} />
      <rect x="42" y="47" width="36" height="10" rx="1.5" fill={primary} />
      <circle cx="60" cy="52" r="7" fill={accent} stroke="#FFFFFF" strokeWidth="2" />
    </svg>
  );
}

function OpvVaccinationScene({
  primary,
  secondary,
  accent,
  styleVariant,
  stage,
}: {
  primary: string;
  secondary: string;
  accent: string;
  styleVariant: PreloaderConfig['animationStyle'];
  stage: StoryStage;
}) {
  // Choose scene emphasis based on stage + configured styleVariant
  const showShieldFocus =
    stage >= 3 || (styleVariant === 'child_immunization' && stage >= 2);
  const showCommunityCarrier = styleVariant === 'community_outreach';

  return (
    <svg
      viewBox="0 0 480 260"
      className="w-full h-auto max-h-[240px] sm:max-h-[270px] select-none"
      role="img"
      aria-label="Ethiopian healthcare professional administering oral polio vaccine drops to a smiling child"
    >
      <defs>
        <linearGradient id="ohbBackdropGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={primary} stopOpacity="0.10" />
          <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.85" />
          <stop offset="100%" stopColor={secondary} stopOpacity="0.10" />
        </linearGradient>
        <linearGradient id="ohbShieldGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={primary} />
          <stop offset="100%" stopColor={secondary} />
        </linearGradient>
        <radialGradient id="ohbImmunityGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.28" />
          <stop offset="70%" stopColor={primary} stopOpacity="0.10" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Soft clinical stage backdrop */}
      <rect x="16" y="12" width="448" height="236" rx="18" fill="url(#ohbBackdropGrad)" stroke="#E2E8F0" strokeWidth="1.2" />

      {/* Subtle public-health geometric grid & horizon */}
      <path d="M 36 206 Q 240 182 444 206" fill="none" stroke={primary} strokeWidth="1.5" strokeOpacity="0.24" />
      <path d="M 54 218 Q 240 198 426 218" fill="none" stroke={accent} strokeWidth="1.5" strokeOpacity="0.3" />

      {/* Subtle medical cross motifs */}
      <g opacity="0.2" fill={primary}>
        <rect x="54" y="38" width="4" height="14" rx="1" />
        <rect x="49" y="43" width="14" height="4" rx="1" />
        <rect x="414" y="42" width="4" height="14" rx="1" />
        <rect x="409" y="47" width="14" height="4" rx="1" />
      </g>

      {/* Stage 2 / OPV Administration Scene */}
      {!showShieldFocus && (
        <g>
          {/* Ambient focus aura behind dropper/child */}
          <circle cx="268" cy="138" r="78" fill="url(#ohbImmunityGlow)" />

          {/* Optional community vaccine carrier cooler box */}
          {showCommunityCarrier && (
            <g transform="translate(36, 152)">
              <rect x="0" y="14" width="54" height="42" rx="6" fill="#FFFFFF" stroke={secondary} strokeWidth="2.2" />
              <rect x="-2" y="8" width="58" height="10" rx="4" fill={primary} />
              <path d="M 14 8 C 14 -2, 40 -2, 40 8" fill="none" stroke={secondary} strokeWidth="2.5" />
              <rect x="24" y="25" width="6" height="18" rx="1" fill={primary} />
              <rect x="18" y="31" width="18" height="6" rx="1" fill={primary} />
              <circle cx="42" cy="44" r="4" fill={accent} />
            </g>
          )}

          {/* Ethiopian Healthcare Professional (Left) */}
          <g transform="translate(88, 36)">
            {/* White Medical Coat Torso */}
            <path
              d="M 22 184 C 22 134, 42 114, 72 114 C 102 114, 122 134, 124 184 Z"
              fill="#FFFFFF"
              stroke={secondary}
              strokeWidth="2.2"
            />
            {/* OHB Blue Inner Collar Shirt */}
            <path d="M 56 114 L 72 142 L 88 114 Z" fill={primary} fillOpacity="0.88" />
            {/* Coat Lapels */}
            <path d="M 52 115 L 67 148 L 54 148 Z" fill="#F5F7FA" stroke="#CBD5E1" strokeWidth="1" />
            <path d="M 92 115 L 77 148 L 90 148 Z" fill="#F5F7FA" stroke="#CBD5E1" strokeWidth="1" />
            {/* OHB Pocket Crest */}
            <rect x="86" y="148" width="18" height="11" rx="2" fill="#F5F7FA" stroke={primary} strokeWidth="1.2" />
            <circle cx="95" cy="153.5" r="2.5" fill={accent} />
            {/* Stethoscope */}
            <path
              d="M 48 118 C 44 142, 54 156, 72 156 C 90 156, 98 142, 95 118"
              fill="none"
              stroke={secondary}
              strokeWidth="3"
              strokeLinecap="round"
            />
            <circle cx="72" cy="164" r="5" fill="#FFFFFF" stroke={secondary} strokeWidth="2.5" />

            {/* Neck & Dignified Head */}
            <rect x="63" y="96" width="18" height="22" rx="6" fill="#9E6240" />
            {/* Traditional neat dark hair bun & hairline */}
            <circle cx="52" cy="54" r="14" fill="#1E1B18" />
            <ellipse cx="72" cy="64" rx="27" ry="31" fill="#1E1B18" />
            <ellipse cx="74" cy="68" rx="23" ry="27" fill="#A86B46" />
            {/* Warm professional facial features */}
            <path d="M 64 62 Q 68 59 72 62" fill="none" stroke="#2D1B12" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M 80 62 Q 84 59 88 62" fill="none" stroke="#2D1B12" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="68" cy="67" r="2" fill="#1E1B18" />
            <circle cx="84" cy="67" r="2" fill="#1E1B18" />
            <path d="M 76 69 L 77 75 L 74 76" fill="none" stroke="#7E482A" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M 69 82 Q 76 87 84 81" fill="none" stroke="#68331D" strokeWidth="2" strokeLinecap="round" />
            {/* Medical Headband / Nurse Trim */}
            <path d="M 51 50 Q 72 37 94 50" fill="none" stroke={primary} strokeWidth="4" strokeLinecap="round" />

            {/* Extended Right Arm & Gentle Hand Holding OPV Dropper */}
            <path
              d="M 106 126 Q 138 122 158 102"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="18"
              strokeLinecap="round"
            />
            <path
              d="M 106 126 Q 138 122 158 102"
              fill="none"
              stroke={secondary}
              strokeWidth="2"
              strokeLinecap="round"
            />
            <ellipse cx="161" cy="100" rx="10" ry="7.5" fill="#A86B46" />
          </g>

          {/* Animated OPV Oral Vaccine Dropper + Falling Drops */}
          <g className="ohb-dropper-tilt">
            <g transform="translate(242, 68) rotate(22)">
              {/* Blue Squeeze Bulb */}
              <path d="M 6 0 C 6 -10, 22 -10, 22 0 L 22 18 L 6 18 Z" fill={primary} stroke={secondary} strokeWidth="1.8" />
              {/* Dropper Collar */}
              <rect x="4" y="18" width="20" height="7" rx="2" fill={secondary} />
              {/* Translucent Dropper Vial Barrel */}
              <rect x="7" y="25" width="14" height="32" rx="3" fill="#FFFFFF" stroke={secondary} strokeWidth="1.6" />
              {/* OPV Amber/Gold Label Band */}
              <rect x="8" y="33" width="12" height="12" fill={accent} fillOpacity="0.9" />
              <line x1="10" y1="39" x2="18" y2="39" stroke="#FFFFFF" strokeWidth="1.6" />
              {/* Graduated Tapered Dropper Nozzle */}
              <path d="M 10 57 L 18 57 L 15.5 72 L 12.5 72 Z" fill="#E0F2FE" stroke={secondary} strokeWidth="1.4" />
            </g>
          </g>

          {/* Animated Vaccine Droplets Descending into Child's Mouth */}
          <g transform="translate(263, 134)">
            <g className="ohb-drop-1">
              <path
                d="M 0 -7 C 4 -1, 5.5 3, 5.5 5.5 A 5.5 5.5 0 1 1 -5.5 5.5 C -5.5 3, -4 -1, 0 -7 Z"
                fill={primary}
                stroke={secondary}
                strokeWidth="1.2"
              />
              <circle cx="-1.5" cy="4.5" r="1.5" fill="#FFFFFF" opacity="0.85" />
            </g>
            <g className="ohb-drop-2">
              <path
                d="M 1 -7 C 4.5 -1, 5.5 3, 5.5 5.5 A 5.5 5.5 0 1 1 -5.5 5.5 C -5.5 3, -4 -1, 1 -7 Z"
                fill={accent}
                stroke={secondary}
                strokeWidth="1.1"
              />
              <circle cx="-1" cy="4.5" r="1.4" fill="#FFFFFF" opacity="0.85" />
            </g>
          </g>

          {/* Concentric Immunity Ripples around Child */}
          <circle cx="305" cy="176" r="20" fill="none" stroke={primary} strokeWidth="1.8" className="ohb-pulse-ring" />
          <circle cx="305" cy="176" r="20" fill="none" stroke={accent} strokeWidth="1.5" className="ohb-pulse-ring-delayed" />

          {/* Young Ethiopian Child Seated & Receiving OPV (Right) */}
          <g transform="translate(265, 118)">
            {/* Child's Torso with Traditional Oromia-Inspired Accent Trim */}
            <path
              d="M 18 102 C 18 72, 34 62, 54 62 C 74 62, 90 72, 92 102 Z"
              fill={primary}
              stroke={secondary}
              strokeWidth="2"
            />
            {/* Woven Scarf Accent Band */}
            <path d="M 32 68 Q 54 80 76 68" fill="none" stroke="#FFFFFF" strokeWidth="4.5" strokeLinecap="round" />
            <path d="M 34 71 Q 54 82 74 71" fill="none" stroke={accent} strokeWidth="2.5" strokeLinecap="round" />

            {/* Child Head Tilted Slightly Upward */}
            <g transform="translate(0, -2) rotate(-10, 52, 42)">
              <rect x="46" y="54" width="12" height="12" rx="4" fill="#9E6240" />
              <ellipse cx="52" cy="34" rx="22" ry="23" fill="#1E1B18" />
              <ellipse cx="50" cy="37" rx="19" ry="20" fill="#B5754F" />
              {/* Happy Calm Eyes Looking Up */}
              <circle cx="42" cy="33" r="2.1" fill="#1E1B18" />
              <circle cx="56" cy="33" r="2.1" fill="#1E1B18" />
              <path d="M 39 28 Q 42 26 45 28" fill="none" stroke="#2D1B12" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M 53 28 Q 56 26 59 28" fill="none" stroke="#2D1B12" strokeWidth="1.4" strokeLinecap="round" />
              {/* Open Mouth Ready for OPV Drops */}
              <ellipse cx="47" cy="47" rx="5.5" ry="4.5" fill="#702820" stroke="#571B14" strokeWidth="1" />
              <path d="M 44 48 Q 47 51 50 48" fill="#D9776C" />
            </g>
          </g>
        </g>
      )}

      {/* Stage 3+ / Protecting Healthy Children & Immunization Shield Scene */}
      {showShieldFocus && (
        <g className="ohb-gentle-float">
          {/* Radiant Protective Halo */}
          <circle cx="240" cy="126" r="88" fill="url(#ohbImmunityGlow)" />
          <circle cx="240" cy="126" r="76" fill="none" stroke={primary} strokeWidth="1.5" strokeDasharray="6 6" className="ohb-slow-orbit" />

          {/* Central OHB Child Protection Shield */}
          <g transform="translate(194, 42)">
            <path
              d="M 46 4 L 86 19 V 58 C 86 85 68 106 46 116 C 24 106 6 85 6 58 V 19 Z"
              fill="url(#ohbShieldGrad)"
              stroke="#FFFFFF"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            <path
              d="M 46 14 L 76 26 V 56 C 76 77 62 94 46 102 C 30 94 16 77 16 56 V 26 Z"
              fill="#FFFFFF"
              fillOpacity="0.14"
            />
            {/* Crisp Immunity Checkmark + Cross */}
            <path
              d="M 29 58 L 41 70 L 65 42"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="46" cy="28" r="5" fill={accent} stroke="#FFFFFF" strokeWidth="1.6" />
          </g>

          {/* Happy Protected Ethiopian Girl (Left of Shield) */}
          <g transform="translate(88, 102)">
            <path d="M 16 118 C 16 86, 30 76, 48 76 C 66 76, 80 86, 82 118 Z" fill={secondary} />
            <path d="M 28 82 Q 48 94 68 82" fill="none" stroke={accent} strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="29" cy="36" r="10" fill="#1E1B18" />
            <circle cx="67" cy="36" r="10" fill="#1E1B18" />
            <ellipse cx="48" cy="46" rx="20" ry="22" fill="#B5754F" />
            <path d="M 32 34 Q 48 20 64 34" fill="#1E1B18" />
            <circle cx="41" cy="44" r="2.2" fill="#1E1B18" />
            <circle cx="55" cy="44" r="2.2" fill="#1E1B18" />
            {/* Joyful Smile */}
            <path d="M 40 53 Q 48 61 56 53" fill="none" stroke="#5A2715" strokeWidth="2.2" strokeLinecap="round" />
            {/* Raised Healthy Wave Arm */}
            <path d="M 18 92 Q 4 74 10 58" fill="none" stroke="#B5754F" strokeWidth="8" strokeLinecap="round" />
          </g>

          {/* Happy Protected Ethiopian Boy (Right of Shield) */}
          <g transform="translate(296, 104)">
            <path d="M 16 116 C 16 84, 30 74, 48 74 C 66 74, 80 84, 82 116 Z" fill={primary} />
            <path d="M 30 80 Q 48 91 66 80" fill="none" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" />
            <ellipse cx="48" cy="42" rx="20" ry="22" fill="#1E1B18" />
            <ellipse cx="48" cy="46" rx="18" ry="20" fill="#A86B46" />
            <circle cx="41" cy="44" r="2.2" fill="#1E1B18" />
            <circle cx="55" cy="44" r="2.2" fill="#1E1B18" />
            <path d="M 40 53 Q 48 61 56 53" fill="none" stroke="#5A2715" strokeWidth="2.2" strokeLinecap="round" />
            {/* Raised Healthy Wave Arm */}
            <path d="M 78 90 Q 92 72 86 56" fill="none" stroke="#A86B46" strokeWidth="8" strokeLinecap="round" />
          </g>
        </g>
      )}
    </svg>
  );
}

export function PolioPreloader({
  onComplete,
  isPreview = false,
  previewPreloader,
  previewBranding,
  onClosePreview,
}: PolioPreloaderProps) {
  const {
    preloader: contextPreloader,
    branding: contextBranding,
    getLogoUrl,
  } = useBranding();

  const effectivePreloader = previewPreloader ?? contextPreloader;
  const effectiveBranding = previewBranding ?? contextBranding;

  const primary = effectiveBranding.primaryColor || '#3A99CF';
  const secondary = effectiveBranding.secondaryColor || '#485EA9';
  const accent = effectiveBranding.accentColor || '#D29441';

  const durationMs = Math.max(3, Math.min(30, effectivePreloader.durationSec || 10)) * 1000;
  const [progress, setProgress] = useState(0); // 0 to 1
  const [runSeed, setRunSeed] = useState(0);
  const [logoErrorStep, setLogoErrorStep] = useState<0 | 1 | 2>(0);
  const completedRef = useRef(false);

  const prefersReducedMotion = useMemo(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  const primaryLogoUrl = getLogoUrl('login_logo', true);
  const resolvedLogoSrc =
    logoErrorStep === 0 ? primaryLogoUrl : logoErrorStep === 1 ? '/assets/ohb-logo.svg' : '';

  // Reset fallback if uploaded asset URL updates
  useEffect(() => {
    setLogoErrorStep(0);
  }, [primaryLogoUrl]);

  // Synchronized RAF timer for exact duration + smooth progress bar + transition
  useEffect(() => {
    completedRef.current = false;
    setProgress(0);

    const effectiveDuration = prefersReducedMotion && !isPreview ? 2500 : durationMs;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const pct = Math.min(1, elapsed / effectiveDuration);
      setProgress(pct);

      if (pct >= 1) {
        if (!completedRef.current) {
          completedRef.current = true;
          if (isPreview) {
            onClosePreview?.();
          } else {
            onComplete?.();
          }
        }
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [durationMs, isPreview, onClosePreview, onComplete, prefersReducedMotion, runSeed]);

  // Storyboard stage calculation aligned cleanly to the 10-second specification:
  // 0-20%: Official Welcome
  // 20-50%: Vaccination in Action
  // 50-70%: Protecting Children
  // 70-90%: Campaign Message
  // 90-100%: Smooth Fade-Out Transition
  const stage: StoryStage =
    progress < 0.2 ? 1 : progress < 0.5 ? 2 : progress < 0.7 ? 3 : progress < 0.9 ? 4 : 5;

  const isFadingOut = stage === 5;
  const fadeOutOpacity = isFadingOut ? Math.max(0, 1 - (progress - 0.9) / 0.1) : 1;
  const percentDisplay = Math.min(100, Math.round(progress * 100));

  const bgClasses =
    effectivePreloader.bgStyle === 'clean_white'
      ? 'bg-white'
      : effectivePreloader.bgStyle === 'soft_sky'
        ? 'bg-gradient-to-b from-white via-[#F3F9FD] to-[#E6F2FA]'
        : 'bg-[#F5F7FA]';

  const sizeConfig =
    effectivePreloader.animationSize === 'compact'
      ? { containerMax: 'max-w-lg', logoBox: 'h-14 max-w-[140px]' }
      : effectivePreloader.animationSize === 'large'
        ? { containerMax: 'max-w-3xl', logoBox: 'h-24 max-w-[220px]' }
        : { containerMax: 'max-w-2xl', logoBox: 'h-20 max-w-[180px]' };

  const stageHeadline =
    stage === 1
      ? effectivePreloader.welcomeTitle
      : stage === 2
        ? 'Oral Polio Vaccination in Action'
        : stage === 3
          ? effectivePreloader.vaccinationMessage
          : effectivePreloader.campaignSlogan;

  const stageSubline =
    stage === 1
      ? effectivePreloader.welcomeSubtitle
      : stage === 2
        ? 'Safe, effective oral polio drops delivered by trained Ethiopian health teams'
        : stage === 3
          ? 'Every vaccinated child strengthens community immunity across Oromia'
          : effectivePreloader.welcomeTitle;

  function handleSkipOrFinish() {
    if (completedRef.current) return;
    completedRef.current = true;
    if (isPreview) {
      onClosePreview?.();
    } else {
      onComplete?.();
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Oromia Health Bureau Polio Vaccination Introduction"
      className={`fixed inset-0 z-50 flex flex-col justify-between overflow-hidden transition-opacity duration-500 ${bgClasses} ${
        isFadingOut ? 'pointer-events-none' : ''
      }`}
      style={{
        opacity: prefersReducedMotion && !isPreview ? 1 : fadeOutOpacity,
        fontFamily: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
      }}
    >
      {/* Official OHB Top Tri-Color Institutional Bar */}
      <div className="h-1.5 w-full flex shrink-0">
        <div className="w-1/2" style={{ backgroundColor: secondary }} />
        <div className="w-1/3" style={{ backgroundColor: primary }} />
        <div className="w-1/6" style={{ backgroundColor: accent }} />
      </div>

      {/* Top Subtle Institutional Header & Preview Controls */}
      <div className="w-full max-w-6xl mx-auto px-4 sm:px-8 pt-4 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 text-xs font-bold tracking-wide uppercase" style={{ color: secondary }}>
          <ShieldCheck className="h-4 w-4 shrink-0" style={{ color: primary }} />
          <span className="truncate">{effectiveBranding.systemName || 'OHB-PCMS'}</span>
        </div>

        <div className="flex items-center gap-2">
          {isPreview ? (
            <>
              <span className="hidden sm:inline text-[11px] font-bold px-2 py-0.5 border border-[#D29441] text-[#D29441] bg-white rounded">
                Live Admin Preview
              </span>
              <button
                type="button"
                onClick={() => setRunSeed((s) => s + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:border-[#3A99CF] hover:text-[#485EA9] rounded transition-colors"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Replay</span>
              </button>
              <button
                type="button"
                onClick={handleSkipOrFinish}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded transition-colors"
              >
                <X className="h-3.5 w-3.5" />
                <span>Close Preview</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleSkipOrFinish}
              className="px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-[#485EA9] border border-transparent hover:border-slate-300 bg-white/70 rounded transition-colors"
            >
              {prefersReducedMotion ? 'Continue to Sign In' : 'Skip Intro'}
            </button>
          )}
        </div>
      </div>

      {/* Main Centered Storyboard Stage */}
      <main className={`w-full ${sizeConfig.containerMax} mx-auto px-4 sm:px-6 flex-1 flex flex-col items-center justify-center text-center py-2`}>
        {/* Dynamic OHB Logo Crest */}
        <div
          className={`flex flex-col items-center justify-center transition-all duration-700 ${
            stage === 1 ? 'scale-105 mb-4 sm:mb-6' : 'scale-95 mb-3 sm:mb-4'
          }`}
        >
          <div
            className="p-3 sm:p-4 bg-white border shadow-sm rounded-2xl flex items-center justify-center relative"
            style={{ borderColor: '#E2E8F0' }}
          >
            <div
              className="absolute inset-0 rounded-2xl pointer-events-none"
              style={{
                boxShadow: `0 0 0 1px ${primary}22`,
              }}
            />
            {resolvedLogoSrc ? (
              <img
                src={resolvedLogoSrc}
                alt={`${effectiveBranding.organizationName} Official Logo`}
                referrerPolicy="no-referrer"
                onError={() => setLogoErrorStep((step) => (step < 2 ? ((step + 1) as 1 | 2) : 2))}
                className={`${sizeConfig.logoBox} w-auto object-contain transition-opacity duration-500`}
              />
            ) : (
              <div className="h-16 w-16">
                <InlineFallbackSeal primary={primary} secondary={secondary} accent={accent} />
              </div>
            )}
          </div>
        </div>

        {/* Central Animated Health & Polio Vaccination Scene (Stages 2-5 or static reduced motion) */}
        {(stage >= 2 || prefersReducedMotion) && (
          <div className="w-full max-w-[480px] mx-auto mb-3 sm:mb-5 transition-all duration-700">
            <OpvVaccinationScene
              primary={primary}
              secondary={secondary}
              accent={accent}
              styleVariant={effectivePreloader.animationStyle}
              stage={prefersReducedMotion ? 3 : stage}
            />
          </div>
        )}

        {/* Stage Typography & Campaign Identity */}
        <div className="space-y-1.5 sm:space-y-2 max-w-xl mx-auto px-2">
          <div className="text-[11px] font-bold tracking-[0.14em] uppercase" style={{ color: primary }}>
            {effectiveBranding.organizationName || 'Oromia Health Bureau'}
          </div>

          <h1
            className="text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight leading-tight transition-all duration-500"
            style={{ color: secondary }}
          >
            {stageHeadline}
          </h1>

          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            {stageSubline}
          </p>
        </div>
      </main>

      {/* Bottom Synchronized Progress Bar */}
      <footer className="w-full max-w-2xl mx-auto px-4 sm:px-6 pb-6 sm:pb-8 pt-2 shrink-0 space-y-2.5">

        <div className="flex items-center gap-3">
          <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-75"
              style={{
                width: `${percentDisplay}%`,
                background: `linear-gradient(90deg, ${secondary} 0%, ${primary} 65%, ${accent} 100%)`,
              }}
            />
          </div>
          <span className="text-xs font-bold tabular-nums w-10 text-right" style={{ color: secondary }}>
            {percentDisplay}%
          </span>
        </div>

        <div className="text-center text-[11px] text-slate-500">
          {effectiveBranding.tagline || 'Polio Eradication & SIA Operations'}
        </div>
      </footer>
    </div>
  );
}
