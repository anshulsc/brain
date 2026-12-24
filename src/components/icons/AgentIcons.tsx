import { useId } from 'react';

import { cx } from '@/core/utils/cx';

export type BrandAgentKey =
  | 'anthropic'
  | 'claude'
  | 'antigravity'
  | 'kimi'
  | 'gemini'
  | 'openai'
  | 'codex'
  | 'opencode';

interface IconProps {
  size?: number;
  className?: string;
}

/** Anthropic Claude starburst — exact glyph geometry, rendered in warm Claude terracotta. */
export function ClaudeIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <path
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        fill="var(--color-accent)"
      />
    </svg>
  );
}

/** Moonshot Kimi Code mark — crisp geometric K with orbital moon dot, theme-safe. */
export function KimiIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <rect x="2" y="2" width="20" height="20" rx="5" fill="currentColor" fillOpacity="0.14" />
      <path
        d="M7.5 6.5v11M16.5 6.5L10.5 12l6.2 5.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17.6" cy="6.6" r="1.7" fill="var(--color-area-career)" />
    </svg>
  );
}

/** Google Gemini four-point sparkle diamond with soft Gemini blue-indigo gradient. */
export function GeminiIcon({ size = 14, className }: IconProps) {
  const gradId = `${useId().replace(/:/g, '')}-gemini`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--color-area-career)" />
          <stop offset="55%" stopColor="var(--color-area-research)" />
          <stop offset="100%" stopColor="var(--color-area-culture)" />
        </linearGradient>
      </defs>
      <path
        d="M12 1.2C12.35 6.7 17.3 11.65 22.8 12C17.3 12.35 12.35 17.3 12 22.8C11.65 17.3 6.7 12.35 1.2 12C6.7 11.65 11.65 6.7 12 1.2Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  );
}

/** OpenAI / Codex geometric knot — currentColor so dark and light themes stay crisp. */
export function OpenAIIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  );
}

/** Google Antigravity CLI (agy) — sleek orbital chevron mark with indigo-cerulean gradient. */
export function AntigravityIcon({ size = 14, className }: IconProps) {
  const gradId = `${useId().replace(/:/g, '')}-agy`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <defs>
        <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--color-area-career)" />
          <stop offset="55%" stopColor="var(--color-area-research)" />
          <stop offset="100%" stopColor="var(--color-area-health)" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.5L4 20.2c-.35.75.42 1.48 1.15 1.08l6.15-3.4a1.45 1.45 0 011.4 0l6.15 3.4c.73.4 1.5-.33 1.15-1.08L12 2.5z"
        fill={`url(#${gradId})`}
      />
      <circle cx="12" cy="11.5" r="2.1" fill="var(--color-void)" fillOpacity="0.88" />
    </svg>
  );
}

/** OpenCode geometric square mark. */
export function OpenCodeIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cx('shrink-0', className)}
    >
      <path d="M320 224V352H192V224H320Z" fill="currentColor" fillOpacity="0.28" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function ProviderIcon({
  provider,
  size = 14,
  className,
}: {
  provider: BrandAgentKey;
  size?: number;
  className?: string;
}) {
  switch (provider) {
    case 'anthropic':
    case 'claude':
      return <ClaudeIcon size={size} {...(className ? { className } : {})} />;
    case 'antigravity':
      return <AntigravityIcon size={size} {...(className ? { className } : {})} />;
    case 'kimi':
      return <KimiIcon size={size} {...(className ? { className } : {})} />;
    case 'gemini':
      return <GeminiIcon size={size} {...(className ? { className } : {})} />;
    case 'openai':
    case 'codex':
      return <OpenAIIcon size={size} {...(className ? { className } : {})} />;
    case 'opencode':
      return <OpenCodeIcon size={size} {...(className ? { className } : {})} />;
  }
}

export type ProgressRingTone = 'working' | 'done' | 'attention' | 'failed';

const TONE_CLASS: Record<ProgressRingTone, string> = {
  working: 'text-accent',
  done: 'text-positive',
  attention: 'text-warning',
  failed: 'text-negative',
};

/** Orca-style clockwise circular progress ring at glyph size. */
export function AgentProgressRing({
  percent,
  tone = 'working',
  size = 16,
  label,
  className,
}: {
  percent: number;
  tone?: ProgressRingTone;
  size?: number;
  label?: string;
  className?: string;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  const arc = clamped === 0 ? 0 : Math.max(8, clamped);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-label={label ?? `${String(clamped)}%`}
      className={cx('block shrink-0 -rotate-90', TONE_CLASS[tone], className)}
    >
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity={0.22} strokeWidth={2.5} />
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        pathLength={100}
        strokeDasharray={`${String(arc)} 100`}
        className="transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none"
      />
    </svg>
  );
}
