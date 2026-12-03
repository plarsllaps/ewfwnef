import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { formatCountdown, getNextScheduledRun } from '../lib/scheduleCountdown';
import type { ScheduleConfig } from '../types/studio';

interface ScheduleCountdownProps {
  config: Pick<
    ScheduleConfig,
    'enabled' | 'dailyTimeLocal' | 'eveningEnabled' | 'eveningTimeLocal' | 'timezone'
  >;
  isGenerating?: boolean;
  compact?: boolean;
}

export function ScheduleCountdown({
  config,
  isGenerating = false,
  compact = false,
}: ScheduleCountdownProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (isGenerating) {
    return (
      <div className="flex items-center gap-2 font-mono tabular-nums">
        <Clock className="h-3.5 w-3.5 text-amber-400" />
        <span className="text-amber-300">Generating Broadcast Now...</span>
      </div>
    );
  }

  const nextRun = getNextScheduledRun(config, new Date(nowMs));

  if (!nextRun) {
    return (
      <div className="flex items-center gap-2 font-mono tabular-nums">
        <Clock className="h-3.5 w-3.5 text-slate-500" />
        <span>Schedule Paused</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 font-mono tabular-nums">
      <Clock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
      <span>
        Next {nextRun.label} ({nextRun.timeHHMM}) in{' '}
        <strong className="font-semibold text-slate-100">
          {formatCountdown(nextRun.remainingMs)}
        </strong>
        {!compact && (
          <span className="text-slate-500"> · {nextRun.timezone}</span>
        )}
      </span>
    </div>
  );
}
