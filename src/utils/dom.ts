export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing required DOM element: #${id}`);
  return node as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text?: string | number | null
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}

export function btn(
  text: string,
  cls: string,
  onClick: (ev: MouseEvent) => void
): HTMLButtonElement {
  const button = el('button', cls, text);
  button.type = 'button';
  button.onclick = onClick;
  return button;
}

export function day(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

export function dmy(isoDate: string): string {
  return isoDate.split('-').reverse().join('/');
}

export function rupees(amount?: string): string {
  return amount ? `₹${amount}` : 'No amount';
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function formatError(err: unknown, fallback = 'Please try again.'): string {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  if (err instanceof Error && err.message) return err.message;
  const obj = err as { message?: string; details?: string; error_description?: string };
  return obj.message || obj.details || obj.error_description || fallback;
}
