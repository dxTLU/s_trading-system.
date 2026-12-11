import type { Engine } from '../../core/engine';
import { ResultBuilder } from '../../core/engine';
import type { AssetInfo, NewsItem, PriceBar } from '../../core/types';
import { analyseSentiment, type SentimentResult, type ToneLabel } from '../sentiment/analyzer';
import { classifyEvent, preferMacro, type Classification, type EventType } from './classifier';
import { buildEntityMatchers, linkEntities, type EntityLink } from './entities';
import { clusterStories } from './dedupe';
import { DAY_MS, formatDate } from '../../utils/time';

export * from './classifier';
export * from './entities';
export * from './dedupe';

export interface ArticleProfile {
  item: NewsItem;
  classification: Classification;
  sentiment: SentimentResult;
  entities: EntityLink[];
}

export type ImpactLabel = 'low' | 'medium' | 'high';
export type TimeSensitivity = 'very high' | 'high' | 'medium' | 'low';

/** The analytical profile of one underlying event, possibly reported by many outlets. */
export interface StoryProfile {
  id: string;
  headline: string;
  articleIds: string[];
  sources: string[];
  firstReportedAt: number;
  lastReportedAt: number;
  eventType: EventType;
  scope: 'company' | 'macro';
  entities: EntityLink[];
  sentiment: { score: number; label: ToneLabel; mixed: boolean; uncertainty: number; explanation: string };
  /** True when outlets reporting this story disagree on tone. */
  contradictoryCoverage: boolean;
  /** Heuristic 0..1 estimate of potential importance (not a probability). */
  impact: number;
  impactLabel: ImpactLabel;
  halfLifeDays: number;
  timeSensitivity: TimeSensitivity;
  /** exp-decay of relevance with age at the as-of time, 0..1. */
  freshness: number;
  classificationConfidence: number;
  evidence: string[];
}

export function profileArticle(item: NewsItem, matchers: ReturnType<typeof buildEntityMatchers>): ArticleProfile {
  const text = item.body ? `${item.headline}. ${item.body}` : item.headline;
  const entities = linkEntities(item, matchers);
  const raw = classifyEvent(text);
  const classification = entities.length === 0 ? preferMacro(raw) : raw;
  return { item, classification, sentiment: analyseSentiment(item.headline), entities };
}

function sensitivity(halfLife: number): TimeSensitivity {
  return halfLife <= 3 ? 'very high' : halfLife <= 7 ? 'high' : halfLife <= 15 ? 'medium' : 'low';
}

/**
 * Profile and deduplicate news. Only items published at or before `asOf` are
 * considered (look-ahead protection), within `lookbackDays`.
 */
export function buildStories(news: readonly NewsItem[], assets: Iterable<AssetInfo>, asOf: number, lookbackDays = 30): StoryProfile[] {
  const from = asOf - lookbackDays * DAY_MS;
  const matchers = buildEntityMatchers(assets);
  const profiles = news.filter((n) => n.publishedAt <= asOf && n.publishedAt >= from).map((n) => profileArticle(n, matchers));
  const byId = new Map(profiles.map((p) => [p.item.id, p]));
  const stories = clusterStories(
    profiles.map((p) => ({ item: p.item, entities: p.entities.map((e) => e.symbol), eventType: p.classification.primary })),
  );
  return stories
    .map((s) => {
      const arts = s.articleIds.map((id) => byId.get(id) as ArticleProfile);
      const rep = byId.get(s.representative.id) as ArticleProfile;
      const scores = arts.map((a) => a.sentiment.score);
      const score = scores.reduce((x, y) => x + y, 0) / scores.length;
      const hasPos = arts.some((a) => a.sentiment.label === 'positive');
      const hasNeg = arts.some((a) => a.sentiment.label === 'negative');
      const mixed = arts.some((a) => a.sentiment.mixed) || (hasPos && hasNeg);
      const label: ToneLabel = mixed && Math.abs(score) < 0.35 ? 'mixed' : score >= 0.15 ? 'positive' : score <= -0.15 ? 'negative' : mixed ? 'mixed' : 'neutral';
      const entityMap = new Map<string, EntityLink>();
      for (const a of arts) for (const e of a.entities) if (!entityMap.has(e.symbol) || (entityMap.get(e.symbol) as EntityLink).relevance < e.relevance) entityMap.set(e.symbol, e);
      const cls = rep.classification;
      const coverage = Math.min(1, 1 + 0.08 * (s.sources.length - 1));
      const impact = Math.min(1, cls.impact * (0.6 + 0.4 * Math.min(1, Math.abs(score) * 1.5)) * coverage);
      const ageDays = (asOf - s.firstReportedAt) / DAY_MS;
      const freshness = Math.pow(0.5, ageDays / cls.halfLifeDays);
      const scope = entityMap.size === 0 ? 'macro' : 'company';
      const profile: StoryProfile = {
        id: s.id,
        headline: rep.item.headline,
        articleIds: s.articleIds,
        sources: s.sources,
        firstReportedAt: s.firstReportedAt,
        lastReportedAt: s.lastReportedAt,
        eventType: cls.primary,
        scope,
        entities: [...entityMap.values()],
        sentiment: { score, label, mixed, uncertainty: arts.reduce((x, a) => x + a.sentiment.uncertainty, 0) / arts.length, explanation: rep.sentiment.explanation },
        contradictoryCoverage: hasPos && hasNeg,
        impact,
        impactLabel: impact >= 0.6 ? 'high' : impact >= 0.35 ? 'medium' : 'low',
        halfLifeDays: cls.halfLifeDays,
        timeSensitivity: sensitivity(cls.halfLifeDays),
        freshness,
        classificationConfidence: cls.confidence,
        evidence: [...new Set(cls.matches.map((m) => `${m.type}: "${m.text}"`))],
      };
      return profile;
    })
    .sort((a, b) => b.firstReportedAt - a.firstReportedAt);
}

export interface NewsDetails {
  lookbackDays: number;
  articlesConsidered: number;
  stories: StoryProfile[];
  macroStories: StoryProfile[];
  /** Same-day close-to-close reaction to company stories, where price data exists. */
  reactions: { storyId: string; date: number; ret: number }[];
}

/** Return of the bar on the publication date (close vs prior close). Undefined if no bar. */
function dayReaction(bars: readonly PriceBar[], t: number): { date: number; ret: number } | undefined {
  const day = Math.floor(t / DAY_MS) * DAY_MS;
  const idx = bars.findIndex((b) => b.t >= day);
  if (idx <= 0) return undefined;
  const bar = bars[idx] as PriceBar;
  if (bar.t - day > 4 * DAY_MS) return undefined;
  return { date: bar.t, ret: bar.close / (bars[idx - 1] as PriceBar).close - 1 };
}

/** Module 2 — News Intelligence. */
export const newsEngine: Engine<NewsDetails> = {
  id: 'news',
  name: 'News Intelligence',
  version: '0.1.0',
  dependsOn: [],
  run(ctx) {
    const lookbackDays = 30;
    const b = new ResultBuilder<NewsDetails>('news', ctx);
    const all = buildStories(ctx.news, ctx.assets.values(), ctx.asOf, lookbackDays);
    const stories = all.filter((s) => s.entities.some((e) => e.symbol === ctx.symbol));
    const macroStories = all.filter((s) => s.scope === 'macro');
    const articlesConsidered = stories.reduce((n, s) => n + s.articleIds.length, 0);
    const details: NewsDetails = { lookbackDays, articlesConsidered, stories, macroStories, reactions: [] };
    if (ctx.news.length === 0) {
      b.limit('critical', 'No news dataset loaded. Import news in the Data Center to enable news intelligence.');
      return b.build('insufficient-data', 'No news data available.', details);
    }
    if (stories.length === 0 && macroStories.length === 0) {
      b.limit('warning', `No news linked to ${ctx.symbol} or the macro environment in the last ${lookbackDays} days.`);
      return b.build('insufficient-data', `No relevant news in the last ${lookbackDays} days.`, details);
    }
    for (const s of stories) {
      const rel = s.entities.find((e) => e.symbol === ctx.symbol)?.relevance ?? 0.5;
      const reaction = dayReaction(ctx.bars, s.firstReportedAt);
      if (reaction) details.reactions.push({ storyId: s.id, ...reaction });
      if (s.sentiment.label === 'neutral') continue;
      const strength = s.impact * s.freshness * rel * Math.min(1, 0.4 + Math.abs(s.sentiment.score));
      const dupNote = s.articleIds.length > 1 ? ` — ${s.articleIds.length} reports from ${s.sources.length} ${s.sources.length === 1 ? 'source' : 'sources'}, counted once` : '';
      const react = reaction ? `; same-day price reaction ${(reaction.ret * 100).toFixed(1)}%` : '';
      b.add({
        claim: `${s.eventType.replace('-', ' ')} (${formatDate(s.firstReportedAt)}): "${s.headline}" — ${s.sentiment.label} tone, ${s.impactLabel} impact potential${dupNote}${react}.`,
        direction: s.sentiment.label === 'positive' ? 'bullish' : s.sentiment.label === 'negative' ? 'bearish' : 'mixed',
        strength,
        method: 'Event classification + story-level sentiment',
        observedAt: s.lastReportedAt,
        dataRefs: s.articleIds,
        values: { impact: +s.impact.toFixed(2), freshness: +s.freshness.toFixed(2), relevance: +rel.toFixed(2), tone: +s.sentiment.score.toFixed(2) },
      });
    }
    for (const s of macroStories.slice(0, 5)) {
      if (s.sentiment.label === 'neutral' || s.freshness < 0.25) continue;
      b.add({
        // A macro headline's tone says nothing about direction for a given asset (a rate hike can
        // help a bank and hurt a bond fund). Economic Intelligence measures that link empirically,
        // so here the story is context only and is not counted in the balance.
        claim: `Macro (${formatDate(s.firstReportedAt)}): "${s.headline}" — ${s.sentiment.label} tone. How ${ctx.symbol} has historically reacted to such releases is measured by Economic Intelligence.`,
        direction: 'neutral',
        strength: 0.35 * s.impact * s.freshness,
        method: 'Macro event classification',
        observedAt: s.lastReportedAt,
        dataRefs: s.articleIds,
      });
    }
    const dupes = articlesConsidered - stories.length;
    if (dupes > 0) b.limit('info', `${articlesConsidered} articles were grouped into ${stories.length} distinct stories (${dupes} duplicate reports not double-counted).`);
    if (stories.length === 0) b.limit('warning', `No company-specific news for ${ctx.symbol} in the last ${lookbackDays} days; only macro context is available.`);
    const sources = new Set(stories.flatMap((s) => s.sources));
    if (stories.length > 0 && sources.size === 1) b.limit('warning', 'All company news comes from a single source — coverage may be one-sided.');
    b.limit('info', 'Event classification and impact scores are rule-based heuristics; they have not been calibrated against subsequent returns.');
    const summary = stories.length
      ? `${stories.length} distinct ${stories.length === 1 ? 'story' : 'stories'} (${articlesConsidered} articles) in ${lookbackDays}d; latest: ${stories[0]?.eventType} — ${stories[0]?.sentiment.label}.`
      : `No company-specific stories; ${macroStories.length} macro stories in ${lookbackDays}d.`;
    return b.build('ok', summary, details);
  },
};
