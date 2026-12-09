export function mountAccessPage(root: HTMLElement, options?: { fetchImpl?: typeof fetch }): {
  ready: Promise<void>;
  destroy(): void;
};
