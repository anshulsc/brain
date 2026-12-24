import { useSyncExternalStore, type CSSProperties } from 'react';
import type { HandsFreeStatus } from '@shared/ipc/handsfree';
import { cx } from '@/core/utils/cx';
import { getOrbLevel, subscribeOrbLevel } from './orbLevel';

interface WaveformMiniProps {
  status: HandsFreeStatus;
  className?: string;
}

export function WaveformMini({ status, className }: WaveformMiniProps) {
  const level = useSyncExternalStore(subscribeOrbLevel, getOrbLevel);
  const active = status === 'listening' || status === 'speaking' || status === 'thinking' || status === 'acting';
  const isSpeaking = status === 'speaking';
  const isListening = status === 'listening';
  const isBusy = status === 'thinking' || status === 'acting' || status === 'connecting';

  // Base bar multipliers for varied natural frequency heights
  const multipliers = [0.4, 0.85, 1.0, 0.7, 0.45];

  return (
    <div
      className={cx('flex items-center gap-[2.5px] h-3 px-1.5 py-0.5 rounded-xs', className)}
      aria-hidden="true"
      title={`Audio status: ${status}`}
    >
      {multipliers.map((mult, idx) => {
        let heightPercent = 25;
        if (isListening) {
          // Dynamic height driven by real-time mic volume level
          heightPercent = Math.min(100, Math.max(20, Math.round((0.2 + level * mult * 0.8) * 100)));
        } else if (isSpeaking) {
          heightPercent = 40; // Controlled by CSS animation
        } else if (isBusy) {
          heightPercent = 35; // Controlled by wave animation
        }

        const barStyle = {
          '--bar-index': idx,
          '--bar-height': `${String(heightPercent)}%`,
          height: isSpeaking || isBusy ? undefined : `${String(heightPercent)}%`,
        } as CSSProperties;

        return (
          <span
            key={idx}
            style={barStyle}
            className={cx(
              'w-[2px] rounded-full transition-all duration-(--duration-micro) ease-(--ease-out)',
              active ? 'bg-accent' : 'bg-ink-faint',
              isSpeaking && 'animate-wave-speak',
              isBusy && 'animate-wave-busy',
              status === 'approval' && 'bg-warning',
              status === 'error' && 'bg-negative',
            )}
          />
        );
      })}
    </div>
  );
}
