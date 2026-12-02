import { ExternalLink } from 'lucide-react';
import type { DailyEdition } from '../types/studio';

interface StoriesBreakdownProps {
  edition: DailyEdition;
}

export function StoriesBreakdown({ edition }: StoriesBreakdownProps) {
  const daysText =
    edition.nearestHoliday.daysAway === 0
      ? 'Today'
      : edition.nearestHoliday.daysAway === 1
        ? 'Tomorrow (1 day away)'
        : `${edition.nearestHoliday.daysAway} days away`;

  return (
    <div className="space-y-6">
      {/* Date + Nearest Holiday Strip */}
      <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <p className="text-xs font-medium text-slate-400">Broadcast Date</p>
            <p className="mt-1 text-lg font-semibold text-slate-50">{edition.dayLabel}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className="font-mono tabular-nums">{edition.dateISO}</span>
              <span aria-hidden="true">·</span>
              <span>Voice: {edition.voiceName}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">Trigger: {edition.triggerSource}</span>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6">
            <p className="text-xs font-medium text-amber-400">Nearest Holiday</p>
            <div className="mt-1 flex items-baseline justify-between gap-3">
              <p className="text-lg font-semibold text-slate-50">{edition.nearestHoliday.name}</p>
              <span className="font-mono text-xs font-medium text-amber-300 tabular-nums shrink-0">
                {daysText}
              </span>
            </div>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
              {edition.holidayTieIn || edition.nearestHoliday.summary}
            </p>
          </div>
        </div>
      </section>

      {/* Stories List */}
      <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-base font-semibold text-slate-50">
            Major Tech News Covered
          </h3>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {edition.stories.length} stories
          </span>
        </div>

        <div className="divide-y divide-slate-800/80">
          {edition.stories.map((story, idx) => (
            <article key={`${story.title}-${idx}`} className="py-5 first:pt-4 last:pb-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="font-mono font-semibold text-amber-400 tabular-nums">
                  0{idx + 1}.
                </span>
                <span>{story.category}</span>
                <span aria-hidden="true">·</span>
                <span>{story.sourceTitle || 'Verified Briefing'}</span>
              </div>

              <h4 className="mt-1.5 text-base font-semibold text-slate-100">
                {story.title}
              </h4>

              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                {story.summary}
              </p>

              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                <span className="font-medium text-slate-200">Impact: </span>
                {story.impact}
              </p>

              {story.sourceUrl && (
                <a
                  href={story.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 hover:text-amber-300"
                >
                  <span>Read source</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </article>
          ))}
        </div>
      </section>

      {/* Narration Script + Grounding Sources */}
      <section className="rounded-xl border border-slate-800/90 bg-[#121824] p-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-base font-semibold text-slate-50">
            Spoken Narration Script
          </h3>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {edition.audioDurationSec}s WAV
          </span>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-300">
          {edition.narrationScript}
        </p>

        {edition.groundingSources.length > 0 && (
          <div className="mt-5 border-t border-slate-800 pt-4">
            <p className="text-xs font-medium text-slate-400">Search Grounding References</p>
            <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {edition.groundingSources.slice(0, 6).map((src) => (
                <li key={src.uri} className="truncate">
                  <a
                    href={src.uri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-amber-400 truncate max-w-full"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0 text-slate-500" />
                    <span className="truncate">{src.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
