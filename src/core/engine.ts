import type { AnalysisContext, Direction, EngineId, EngineResult, Evidence, Limitation } from './types';

/** Contract implemented by every analytical engine. Engines must be pure and deterministic. */
export interface Engine<TDetails = unknown> {
  readonly id: EngineId;
  readonly name: string;
  readonly version: string;
  /** Engines whose results this engine consumes. */
  readonly dependsOn: readonly EngineId[];
  run(ctx: AnalysisContext, upstream: ReadonlyMap<EngineId, EngineResult>): EngineResult<TDetails>;
}

/** Small helper that accumulates evidence and limitations with consistent ids. */
export class ResultBuilder<T> {
  readonly evidence: Evidence[] = [];
  readonly limitations: Limitation[] = [];
  readonly methods = new Set<string>();
  private n = 0;
  constructor(
    readonly engine: EngineId,
    readonly ctx: AnalysisContext,
  ) {}

  add(e: Omit<Evidence, 'id' | 'engine' | 'observedAt' | 'dataRefs'> & { observedAt?: number; dataRefs?: string[] }): void {
    this.methods.add(e.method);
    this.evidence.push({
      id: `${this.engine}:${this.ctx.symbol}:${++this.n}`,
      engine: this.engine,
      observedAt: e.observedAt ?? this.lastBarTime(),
      dataRefs: e.dataRefs ?? (this.ctx.provenance ? [this.ctx.provenance.datasetId] : []),
      claim: e.claim,
      direction: e.direction,
      strength: Math.max(0, Math.min(1, e.strength)),
      method: e.method,
      ...(e.values ? { values: e.values } : {}),
    });
  }

  limit(severity: Limitation['severity'], message: string): void {
    this.limitations.push({ engine: this.engine, severity, message });
  }

  lastBarTime(): number {
    const b = this.ctx.bars[this.ctx.bars.length - 1];
    return b ? b.t : this.ctx.asOf;
  }

  /** Net stance from accumulated evidence; neutral when the balance is weak. */
  stance(threshold = 0.2): Direction {
    let pos = 0;
    let neg = 0;
    for (const e of this.evidence) {
      if (e.direction === 'bullish') pos += e.strength;
      else if (e.direction === 'bearish') neg += e.strength;
    }
    const total = pos + neg;
    if (total < 0.3) return 'neutral';
    const net = (pos - neg) / total;
    if (net > threshold) return 'bullish';
    if (net < -threshold) return 'bearish';
    return pos > 0.5 && neg > 0.5 ? 'mixed' : 'neutral';
  }

  build(status: EngineResult['status'], summary: string, details: T, stance?: Direction): EngineResult<T> {
    return {
      engine: this.engine,
      symbol: this.ctx.symbol,
      asOf: this.ctx.asOf,
      status,
      stance: stance ?? (status === 'ok' ? this.stance() : 'neutral'),
      summary,
      evidence: this.evidence,
      limitations: this.limitations,
      methods: [...this.methods],
      details,
    };
  }
}
