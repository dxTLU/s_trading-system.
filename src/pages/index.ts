import type { Page } from './types';
import { overviewPage } from './overview';
import { marketsPage } from './markets';
import { newsPage } from './news';
import { technicalPage } from './technical';
import { predictionsPage } from './predictions';
import { riskPage } from './risk';
import { assistantPage } from './assistant';
import { dataCenterPage } from './data-center';
import { settingsPage } from './settings';
import { plannedPage } from './planned';
import { economicPage } from './economic';
import { fundamentalsPage } from './fundamentals';
import { livePage } from './live';
import { sourcesPage } from './sources';

/** Navigation order follows the APEX specification. */
export const PAGES: Page[] = [
  overviewPage,
  marketsPage,
  livePage,
  newsPage,
  economicPage,
  technicalPage,
  fundamentalsPage,
  plannedPage('quant', 'Quant Lab', 'Quant Lab — Quantitative Intelligence', [7, 9]),
  plannedPage('patterns', 'Pattern Discovery', 'Pattern Discovery — Historical Analogues', [8]),
  predictionsPage,
  riskPage,
  plannedPage('portfolio', 'Portfolio', 'Portfolio — Portfolio Intelligence', [15]),
  plannedPage('backtesting', 'Backtesting', 'Backtesting — Strategy Testing', [13]),
  plannedPage('paper', 'Paper Trading', 'Paper Trading — Simulated Execution', [14]),
  assistantPage,
  dataCenterPage,
  sourcesPage,
  settingsPage,
];

export const PLANNED_IDS = new Set(['quant', 'patterns', 'portfolio', 'backtesting', 'paper']);
