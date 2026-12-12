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
  /**
   * Re-render automatically when live prices change the analysed data (skipped while
   * the user is typing in one of the page's inputs). Pages that patch themselves
   * (the Live page) leave this off and listen to `live:updated` directly.
   */
  liveRefresh?: boolean;
  render(el: HTMLElement, ctx: PageContext): void | (() => void);
}
