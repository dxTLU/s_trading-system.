import { describe, expect, it } from 'vitest';
import { analyseSentiment, splitClauses } from '../../src/engines/sentiment';

describe('contextual sentiment', () => {
  it('recognises the opposing signals in "revenue increased, but outlook lowered"', () => {
    const s = analyseSentiment('Company revenue increased, but management lowered its future outlook.');
    expect(s.mixed).toBe(true);
    expect(s.score).toBeLessThan(0);
    expect(s.forwardLooking).toBe(true);
    expect(s.explanation).toMatch(/opposing signals/);
    expect(s.explanation).toMatch(/contrast marker/);
  });
  it('a basic word count would call it positive — we do not', () => {
    expect(analyseSentiment('Company revenue increased.').label).toBe('positive');
    expect(analyseSentiment('Company revenue increased, but management lowered its future outlook.').label).not.toBe('positive');
  });
  it('handles negation', () => {
    expect(analyseSentiment('Results were strong').score).toBeGreaterThan(0);
    expect(analyseSentiment('Results were not strong').score).toBeLessThan(0);
    expect(analyseSentiment('The company did not lower its guidance').score).toBeGreaterThan(0);
  });
  it('weights the main clause after "despite" above the conceded clause', () => {
    const s = analyseSentiment('Despite weak demand, the company raised its full-year guidance');
    expect(s.score).toBeGreaterThan(0);
    expect(s.clauses.find((c) => c.role === 'conceded')).toBeTruthy();
  });
  it('applies intensifiers', () => {
    expect(Math.abs(analyseSentiment('Shares fell sharply').score)).toBeGreaterThan(Math.abs(analyseSentiment('Shares fell').score));
  });
  it('detects uncertainty and neutral text', () => {
    expect(analyseSentiment('The company may consider a possible sale, reportedly').uncertainty).toBeGreaterThan(0.3);
    expect(analyseSentiment('The board meets on Tuesday').label).toBe('neutral');
  });
  it('covers guidance inflections', () => {
    for (const h of ['XYZ cuts 2025 forecast', 'XYZ slashed its annual outlook', 'XYZ is lowering guidance']) expect(analyseSentiment(h).score).toBeLessThan(-0.4);
    for (const h of ['XYZ raises full-year guidance', 'XYZ lifted its outlook']) expect(analyseSentiment(h).score).toBeGreaterThan(0.4);
  });
  it('splits clauses on contrast markers', () => {
    expect(splitClauses('Sales rose; however margins fell').map((c) => c.role)).toEqual(['normal', 'dominant']);
  });
});
