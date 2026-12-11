import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { EngineId, EngineResult } from '../../core/types';
import type { NewsDetails } from '../news';
import { mean, stdev } from '../../analytics/statistics';
import { DAY_MS } from '../../utils/time';

export * from './analyzer';

export interface SentimentDetails {
  articles: number;
  stories: number;
  averageTone: number;
  toneDispersion: number;
  averageUncertainty: number;
  mixedStories: number;
  contradictoryStories: number;
  recentTone: number | null;
  priorTone: number | null;
}

/**
 * Module 3 — Sentiment Intelligence. Aggregates the tone of the news linked to an
 * asset (as profiled by the News engine): average tone, dispersion, uncertainty,
 * contradictory coverage and tone shift.
 */
export const sentimentEngine: Engine<SentimentDetails> = {
  id: 'sentiment',
  name: 'Sentiment Intelligence',
  version: '0.1.0',
  dependsOn: ['news'],
  run(ctx, upstream: ReadonlyMap<EngineId, EngineResult>) {
    const b = new ResultBuilder<SentimentDetails>('sentiment', ctx);
    const news = upstream.get('news') as EngineResult<NewsDetails> | undefined;
    const empty: SentimentDetails = { articles: 0, stories: 0, averageTone: 0, toneDispersion: 0, averageUncertainty: 0, mixedStories: 0, contradictoryStories: 0, recentTone: null, priorTone: null };
    if (!news || news.status !== 'ok' || news.details.stories.length === 0) {
      b.limit('warning', 'No linked news in the lookback window — tone cannot be assessed.');
      return b.build('insufficient-data', 'No linked news to assess.', empty);
    }
    const stories = news.details.stories;
    const tones = stories.map((s) => s.sentiment.score);
    const uncertainty = mean(stories.map((s) => s.sentiment.uncertainty));
    const mixedStories = stories.filter((s) => s.sentiment.mixed).length;
    const contradictory = stories.filter((s) => s.contradictoryCoverage).length;
    const recentCut = ctx.asOf - 7 * DAY_MS;
    const recent = stories.filter((s) => s.firstReportedAt >= recentCut).map((s) => s.sentiment.score);
    const prior = stories.filter((s) => s.firstReportedAt < recentCut).map((s) => s.sentiment.score);
    const details: SentimentDetails = {
      articles: stories.reduce((n, s) => n + s.articleIds.length, 0),
      stories: stories.length,
      averageTone: mean(tones),
      toneDispersion: tones.length > 1 ? stdev(tones) : 0,
      averageUncertainty: uncertainty,
      mixedStories,
      contradictoryStories: contradictory,
      recentTone: recent.length ? mean(recent) : null,
      priorTone: prior.length ? mean(prior) : null,
    };
    const latest = Math.max(...stories.map((s) => s.firstReportedAt));
    const refs = stories.flatMap((s) => s.articleIds).slice(0, 50);
    const tone = details.averageTone;
    if (Math.abs(tone) >= 0.1)
      b.add({
        claim: `Average tone across ${stories.length} distinct ${stories.length === 1 ? 'story' : 'stories'} is ${tone > 0 ? 'positive' : 'negative'} (${tone.toFixed(2)}).`,
        direction: tone > 0 ? 'bullish' : 'bearish',
        strength: Math.min(1, Math.abs(tone) * 1.5) * Math.min(1, stories.length / 3),
        method: 'Lexicon tone, story-level (deduplicated)',
        observedAt: latest,
        dataRefs: refs,
        values: { tone: +tone.toFixed(3), stories: stories.length },
      });
    if (details.recentTone !== null && details.priorTone !== null && Math.abs(details.recentTone - details.priorTone) >= 0.3)
      b.add({
        claim: `Tone shifted ${details.recentTone > details.priorTone ? 'up' : 'down'} in the last 7 days (${details.priorTone.toFixed(2)} → ${details.recentTone.toFixed(2)}).`,
        direction: details.recentTone > details.priorTone ? 'bullish' : 'bearish',
        strength: Math.min(1, Math.abs(details.recentTone - details.priorTone)),
        method: 'Tone shift (7d vs prior)',
        observedAt: latest,
        dataRefs: refs,
      });
    if (mixedStories > 0)
      b.add({
        claim: `${mixedStories} ${mixedStories === 1 ? 'story contains' : 'stories contain'} opposing signals within the same report (e.g. results up but outlook down).`,
        direction: 'mixed',
        strength: Math.min(1, mixedStories / stories.length + 0.2),
        method: 'Contrast-clause detection',
        observedAt: latest,
        dataRefs: refs,
      });
    if (uncertainty > 0.25) b.limit('info', `Coverage contains a high share of speculative/uncertain language (${(uncertainty * 100).toFixed(0)}%).`);
    if (contradictory > 0) b.limit('warning', `${contradictory} ${contradictory === 1 ? 'story is' : 'stories are'} reported with contradictory tone by different sources.`);
    b.limit('info', 'Sentiment is rule-based (lexicon + contrast rules). It does not understand sarcasm, domain nuance or numbers in context.');
    const summary = `Tone ${tone >= 0.1 ? 'positive' : tone <= -0.1 ? 'negative' : 'neutral'} (${tone.toFixed(2)}) across ${stories.length} stories / ${details.articles} articles; ${mixedStories} mixed.`;
    return b.build('ok', summary, details);
  },
};
