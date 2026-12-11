import type { ApexApplication } from '../core/application';

export interface PageContext {
  app: ApexApplication;
  navigate(route: string): void;
  /** Re-render the current page. */
  refresh(): void;
}

export interface Page {
  id: string;
  title: string;
  short: string;
  /** Module numbers this page exposes (for the planned/active indicator). */
  modules?: number[];
  render(el: HTMLElement, ctx: PageContext): void | (() => void);
}
