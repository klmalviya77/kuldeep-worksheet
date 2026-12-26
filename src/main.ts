import './styles/main.css';
import { createDriveAssetProvider } from './api/drive';
import { bulkSaveItems, loadAllItems, saveItem, softDeleteItem } from './api/repository';
import { getSession, signInWithEmail, signOut } from './api/supabase';
import { isSupabaseConfigured } from './config';
import { parseOrderExcelFile } from './utils/excelImport';
import type {
  AssetProvider,
  FilterName,
  ItemRecord,
  OrderItem,
  PdfItem,
  PdfVersion,
  Priority,
  QuoteItem,
  QuoteRevision,
  QuoteStatus,
  SiteItem,
  TabName,
  TaskItem,
  WorkStatus,
  WorksheetItem
} from './types';
import { $, btn, day, dmy, el, formatError, newId, rupees } from './utils/dom';

const UI_STATE_KEY = 'kw_ui_state';

interface UiState {
  tab: TabName;
  site: string | null;
  folder: string | null;
  filter: FilterName;
}

interface UploadJob {
  id: string;
  name: string;
  percent: number;
  stage: string;
  state: 'running' | 'done' | 'error';
}

// App state
let items: ItemRecord = {};
let ready = false;
let tab: TabName = 'home';
let site: string | null = null;
let filter: FilterName = 'All';
let searchQuery = '';
let editing: TaskItem | null = null;
let oldSite: string | null = null;
let qOld: QuoteItem | null = null;
let qNew = false;
let folder: string | null = null;
let assets: AssetProvider | null = null;
let pdfTarget: PdfItem | null = null;
let uploadJobs: UploadJob[] = [];

const DEFAULT_SHEETS = ['ORDER SHEET 2026', 'SAMPLE SHEET', 'OCT-2026'];
let orderSheet = DEFAULT_SHEETS[0];
let orderFilter: 'ALL' | 'PENDING' | 'DONE' = 'ALL';
let orderSearch = '';

const ORDER_COL_WIDTHS_KEY = 'kw_order_col_widths';
const DEFAULT_COL_WIDTHS = [160, 95, 240, 65, 65, 100, 95, 120, 95, 180, 56];

function loadOrderColWidths(): number[] {
  try {
    const raw = localStorage.getItem(ORDER_COL_WIDTHS_KEY);
    if (!raw) return [...DEFAULT_COL_WIDTHS];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length === DEFAULT_COL_WIDTHS.length) {
      return parsed.map((n, i) => (typeof n === 'number' && n >= 44 ? n : DEFAULT_COL_WIDTHS[i]));
    }
  } catch {
    // Ignore corrupted widths
  }
  return [...DEFAULT_COL_WIDTHS];
}

function saveOrderColWidths(widths: number[]): void {
  try {
    localStorage.setItem(ORDER_COL_WIDTHS_KEY, JSON.stringify(widths));
  } catch {
    // Ignore storage errors
  }
}

async function deleteOrderSheet(sheetName: string): Promise<void> {
  const sheetRows = orders().filter((o) => o.sheet === sheetName);
  if (!sheetRows.length) {
    setMessage('Is sheet mein delete karne ke liye koi rows nahi hain.');
    return;
  }

  const ok = await confirmAction(
    'Delete entire sheet?',
    `“${sheetName}” ki sabhi ${sheetRows.length} rows delete ho jayengi. Pakka delete karna hai?`,
    'Yes, delete'
  );
  if (!ok) return;

  setMessage(`Deleting ${sheetRows.length} rows from “${sheetName}”…`);
  for (const row of sheetRows) {
    await remove(row.id);
  }

  const remainingSheets = [...new Set([...DEFAULT_SHEETS, ...orders().map((o) => o.sheet)])];
  orderSheet = remainingSheets[0] || DEFAULT_SHEETS[0];
  render();
  setMessage(`✅ “${sheetName}” delete ho gayi.`);
}


function setProfileLabel(email?: string | null): void {
  const label = $('profileName');
  if (!email) {
    label.textContent = 'Not logged in';
    return;
  }
  const cleanName = email.split('@')[0] || email;
  label.textContent = `${cleanName} (${email})`;
}

function closeMenu(): void {
  const panel = $('menuPanel');
  const button = $('menuBtn');
  panel.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}

function toggleMenu(): void {
  const panel = $('menuPanel');
  const button = $('menuBtn');
  const nextHidden = !panel.hidden;
  panel.hidden = nextHidden;
  button.setAttribute('aria-expanded', String(!nextHidden));
}

function loadUiState(): void {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<UiState>;
    const validTabs: TabName[] = ['home', 'sites', 'quotes', 'orders'];
    const validFilters: FilterName[] = ['All', 'Pending', 'Running', 'Done', 'Late', 'Today', 'Tomorrow'];

    if (saved.tab && validTabs.includes(saved.tab)) tab = saved.tab;
    if (saved.filter && validFilters.includes(saved.filter)) filter = saved.filter;
    site = typeof saved.site === 'string' && saved.site.trim() ? saved.site : null;
    folder = typeof saved.folder === 'string' ? saved.folder : null;
  } catch {
    // Ignore corrupted local state
  }
}

function saveUiState(): void {
  try {
    const state: UiState = { tab, site, folder, filter };
    localStorage.setItem(UI_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

// Upload progress banner
function getUploadBanner(): HTMLDivElement {
  let banner = document.getElementById('uploadBanner') as HTMLDivElement | null;
  if (!banner) {
    banner = el('div', 'upload-banner');
    banner.id = 'uploadBanner';
    const main = document.querySelector('main');
    const msg = document.getElementById('msg');
    if (main && msg) main.insertBefore(banner, msg);
  }
  return banner;
}

function renderUploadBanner(): void {
  const banner = getUploadBanner();
  banner.replaceChildren();

  for (const job of uploadJobs) {
    const card = el('div', `upload-job ${job.state === 'running' ? '' : job.state}`.trim());

    const meta = el('div', 'upload-meta');
    meta.append(el('span', 'upload-name', `📄 ${job.name}`), el('span', '', `${job.percent}%`));

    const track = el('div', 'upload-track');
    const fill = el('div', 'upload-fill');
    fill.style.width = `${job.percent}%`;
    track.append(fill);

    card.append(meta, track, el('div', 'upload-stage', job.stage));
    banner.append(card);
  }
}

function updateUploadJob(id: string, patch: Partial<UploadJob>): void {
  const job = uploadJobs.find((j) => j.id === id);
  if (!job) return;
  Object.assign(job, patch);
  renderUploadBanner();
}

function removeUploadJobLater(id: string, delayMs: number): void {
  window.setTimeout(() => {
    uploadJobs = uploadJobs.filter((j) => j.id !== id);
    renderUploadBanner();
  }, delayMs);
}

// Selectors
const sameSite = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const all = (): WorksheetItem[] => Object.values(items);
const tasks = (): TaskItem[] => all().filter((x): x is TaskItem => x.type === 'task');
const orders = (): OrderItem[] => all().filter((x): x is OrderItem => x.type === 'order');
const papers = (): (QuoteItem | PdfItem)[] =>
  all().filter((x): x is QuoteItem | PdfItem => x.type === 'quote' || x.type === 'pdf');
const sites = (): string[] =>
  [...new Set(all().map((x) => (x.type === 'site' || x.type === 'task' ? x.site.trim() : '')).filter(Boolean))].sort();
const siteInfo = (name: string): Partial<SiteItem> =>
  all().find((x): x is SiteItem => x.type === 'site' && sameSite(x.site, name)) ?? {};
const isLate = (t: TaskItem): boolean => t.status !== 'Done' && Boolean(t.date) && t.date < day(0);

const matchFilter: Record<FilterName, (t: TaskItem) => boolean> = {
  All: () => true,
  Pending: (t) => t.status === 'Pending',
  Running: (t) => t.status === 'Running',
  Done: (t) => t.status === 'Done',
  Late: isLate,
  Today: (t) => t.date === day(0),
  Tomorrow: (t) => t.date === day(1)
};

function setMessage(text: string): void {
  $('msg').textContent = text;
}

function confirmAction(title: string, message: string, yesText = 'Yes, delete'): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = el('dialog');
    dlg.append(el('h2', '', title), el('p', '', message));

    const actions = el('div', 'row');
    const finish = (ok: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(ok);
    };

    const noBtn = btn('Cancel', '', () => finish(false));
    const yesBtn = btn(yesText, 'primary', () => finish(true));
    if (yesText.toLowerCase().includes('delete')) {
      yesBtn.style.background = 'var(--red)';
      yesBtn.style.borderColor = 'var(--red)';
      yesBtn.style.color = '#fff';
    }

    actions.append(noBtn, yesBtn);
    dlg.append(actions);
    dlg.oncancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    document.body.append(dlg);
    dlg.showModal();
  });
}

function chooseDeleteMode(title: string, singleLabel: string, allLabel: string): Promise<'single' | 'all' | null> {
  return new Promise((resolve) => {
    const dlg = el('dialog');
    dlg.append(el('h2', '', title), el('p', 'mute', 'Choose what you want to delete:'));

    const finish = (mode: 'single' | 'all' | null) => {
      dlg.close();
      dlg.remove();
      resolve(mode);
    };

    const singleBtn = btn(singleLabel, 'wide', () => finish('single'));
    const allBtn = btn(allLabel, 'primary wide', () => finish('all'));
    allBtn.style.background = 'var(--red)';
    allBtn.style.borderColor = 'var(--red)';
    allBtn.style.color = '#fff';
    const cancelBtn = btn('Cancel', 'wide', () => finish(null));

    dlg.append(singleBtn, el('p'), allBtn, el('p'), cancelBtn);
    dlg.oncancel = (e) => {
      e.preventDefault();
      finish(null);
    };
    document.body.append(dlg);
    dlg.showModal();
  });
}

function needAuth(): void {
  const loginDlg = $<HTMLDialogElement>('login');
  if (isSupabaseConfigured() && !loginDlg.open) {
    loginDlg.showModal();
  } else {
    setMessage('Not connected. Check your .env config and internet, then reload.');
  }
}

async function put(item: WorksheetItem): Promise<boolean> {
  const previous = items[item.id];
  items[item.id] = item;
  render();

  try {
    await saveItem(item);
    setMessage('');
    return true;
  } catch (err) {
    if (previous) items[item.id] = previous;
    else delete items[item.id];
    render();
    setMessage(`Not saved: ${formatError(err)}`);
    console.error('Save error:', err);
    return false;
  }
}

async function remove(id: string): Promise<void> {
  const previous = items[id];
  delete items[id];
  render();

  try {
    await softDeleteItem(id, previous?.type);
    setMessage('');
  } catch (err) {
    if (previous) items[id] = previous;
    render();
    setMessage(`Not deleted: ${formatError(err)}`);
    console.error('Delete error:', err);
  }
}

async function loadData(): Promise<void> {
  try {
    items = await loadAllItems();
    ready = true;
    setMessage('');
    render();
    void remind(false);
  } catch (err) {
    setMessage(`Could not load: ${formatError(err)}`);
    console.error('Load error:', err);
  }
}

// Rendering helpers
function taskCard(t: TaskItem): HTMLDivElement {
  const statusNext: Record<WorkStatus, WorkStatus> = {
    Pending: 'Running',
    Running: 'Done',
    Done: 'Pending'
  };
  const cls = `box task ${t.status}${isLate(t) ? ' late' : t.pri === 'Urgent' ? ' urgent' : ''}`;
  const card = el('div', cls);
  const when = !t.date ? '' : t.date === day(0) ? 'Today' : t.date === day(1) ? 'Tomorrow' : dmy(t.date);

  const top = el('div', 'top');
  const textCol = el('div');
  textCol.append(
    el('b', '', t.name),
    el('small', '', [t.site, when, isLate(t) ? '⚠️ Late' : '', t.pri === 'Urgent' ? 'Urgent' : ''].filter(Boolean).join(', '))
  );
  top.append(textCol);
  card.append(top);

  if (t.note) card.append(el('p', '', t.note));

  const actions = el('div', 'act');
  actions.append(
    btn(`${t.status} ↻`, 'st', () => void put({ ...t, status: statusNext[t.status] })),
    btn('✏️ Edit', '', () => openWork(t))
  );
  card.append(actions);
  return card;
}

function renderGlobalSearchResults(box: HTMLElement, query: string): void {
  box.replaceChildren();

  const matchedTasks = tasks().filter(
    (t) =>
      matchFilter[filter](t) &&
      `${t.name} ${t.site} ${t.note} ${t.status} ${t.pri}`.toLowerCase().includes(query)
  );

  const matchedSites = sites()
    .map((name) => ({ name, info: siteInfo(name) }))
    .filter(({ name, info }) =>
      `${name} ${info.location || ''} ${info.details || ''}`.toLowerCase().includes(query)
    );

  const matchedQuotes = all().filter(
    (x): x is QuoteItem =>
      x.type === 'quote' &&
      `${x.name} ${x.place} ${x.status} ${x.revs.map((r) => `${r.amount} ${r.info} ${r.why}`).join(' ')}`
        .toLowerCase()
        .includes(query)
  );

  const matchedPdfs = all().filter(
    (x): x is PdfItem =>
      x.type === 'pdf' &&
      `${x.place} ${x.files.map((f) => f.name).join(' ')}`.toLowerCase().includes(query)
  );

  if (matchedTasks.length) {
    box.append(el('h2', '', `Work (${matchedTasks.length})`), ...matchedTasks.map(taskCard));
  }

  if (matchedSites.length) {
    box.append(el('h2', '', `Sites (${matchedSites.length})`));
    matchedSites.forEach(({ name, info }) => {
      const card = el('div', 'box folder');
      card.append(el('b', '', `📁 ${name}`));
      if (info.location) card.append(el('p', '', `📍 ${info.location}`));
      if (info.details) card.append(el('small', '', info.details.slice(0, 120)));
      const act = el('div', 'act');
      act.append(
        btn('Open site', 'primary', () => {
          tab = 'sites';
          site = name;
          filter = 'All';
          searchQuery = '';
          saveUiState();
          render();
        })
      );
      card.append(act);
      box.append(card);
    });
  }

  if (matchedQuotes.length) {
    box.append(el('h2', '', `Quotes (${matchedQuotes.length})`));
    matchedQuotes.forEach((x) => {
      const rev = x.revs.at(-1);
      const card = el('div', 'box folder');
      card.append(
        el('b', '', `🧾 ${x.name}`),
        el('p', '', [x.place, rupees(rev?.amount), x.status].filter(Boolean).join(', '))
      );
      const act = el('div', 'act');
      act.append(btn('✏️ Edit', '', () => openQuote(x)));
      card.append(act);
      box.append(card);
    });
  }

  if (matchedPdfs.length) {
    box.append(el('h2', '', `PDFs (${matchedPdfs.length})`));
    matchedPdfs.forEach((item) => box.append(pdfCard(item)));
  }

  if (!matchedTasks.length && !matchedSites.length && !matchedQuotes.length && !matchedPdfs.length) {
    box.append(el('p', 'mute', `Nothing found for “${query}”.`));
  }
}

function renderTaskList(box: HTMLElement): void {
  const q = searchQuery.trim().toLowerCase();

  if (!site && tab === 'home' && q) {
    renderGlobalSearchResults(box, q);
    return;
  }

  const filtered = tasks().filter(
    (t) =>
      (!site || sameSite(t.site, site)) &&
      matchFilter[filter](t) &&
      (!q || `${t.name} ${t.site} ${t.note} ${t.status}`.toLowerCase().includes(q))
  );

  box.replaceChildren();

  const addGroup = (title: string, group: TaskItem[]): void => {
    if (!group.length) return;
    const sorted = [...group].sort(
      (a, b) => Number(b.pri === 'Urgent') - Number(a.pri === 'Urgent') || (a.date || '9').localeCompare(b.date || '9')
    );
    box.append(el('h2', '', `${title} (${sorted.length})`), ...sorted.map(taskCard));
  };

  const open = filtered.filter((t) => t.status !== 'Done');
  addGroup('⚠️ Late', open.filter(isLate));
  addGroup('Today', open.filter((t) => t.date === day(0)));
  addGroup('Tomorrow', open.filter((t) => t.date === day(1)));
  addGroup('Later or no date', open.filter((t) => !t.date || t.date > day(1)));
  addGroup('✅ Done', filtered.filter((t) => t.status === 'Done'));

  if (!filtered.length && ready) {
    box.append(el('p', 'mute', site ? `No work for ${site} here. Tap “+ Add work”.` : 'No work here. Tap “+ Add work”.'));
  }
}

function pickPdf(existing: PdfItem | null): void {
  pdfTarget = existing;
  const input = $<HTMLInputElement>('file');
  input.value = '';
  input.click();
}

function openPdfInDrive(ver: PdfVersion, fallbackUrl?: string): void {
  const url = ver.url || fallbackUrl || '';
  if (!url) {
    setMessage('No Google Drive link found for this PDF.');
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function pdfCard(item: PdfItem): HTMLDivElement {
  const lastIndex = item.files.length - 1;
  const card = el('div', 'box');

  const renderLink = (ver: PdfVersion, i: number): HTMLParagraphElement => {
    const p = el('p');
    const a = el('a', '', `📄 ${ver.name}`);
    a.href = ver.url || item.pdf_path || '#';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.onclick = (e) => {
      e.preventDefault();
      openPdfInDrive(ver, item.pdf_path);
    };
    p.append(
      a,
      el('br'),
      el('small', '', `${item.place ? `${item.place} · ` : ''}${i ? `Revision ${i}` : 'Original'}, ${dmy(ver.date)} · Drive`)
    );
    return p;
  };

  if (lastIndex >= 0) {
    card.append(renderLink(item.files[lastIndex], lastIndex));
  }

  if (lastIndex > 0) {
    const details = el('details');
    details.append(el('summary', '', `Old versions (${lastIndex})`));
    for (let i = lastIndex - 1; i >= 0; i--) {
      details.append(renderLink(item.files[i], i));
    }
    card.append(details);
  }

  const uploadBtn = btn('⬆️ Upload revised', '', () => pickPdf(item));
  uploadBtn.disabled = !assets;

  const delBtn = btn('Delete', '', async () => {
    if (item.files.length > 1) {
      const mode = await chooseDeleteMode(
        'Delete PDF quotation',
        `Delete latest only (${item.files[item.files.length - 1].name})`,
        `Delete ALL versions (${item.files.length})`
      );
      if (!mode) return;

      if (mode === 'single') {
        const latest = item.files[item.files.length - 1];
        const remaining = item.files.slice(0, -1);
        const ok = await put({
          ...item,
          pdf_path: remaining[remaining.length - 1]?.url || '',
          files: remaining
        });
        if (ok && assets && latest.asset) {
          try {
            await assets.remove(latest.asset);
          } catch {
            // Keep DB update successful
          }
        }
        return;
      }

      const confirmed = await confirmAction(
        'Confirm delete all',
        `Is PDF ke sabhi ${item.files.length} versions delete ho jayenge. Pakka delete karna hai?`
      );
      if (!confirmed) return;
    } else {
      const confirmed = await confirmAction(
        'Delete PDF?',
        `“${item.files[0]?.name || 'PDF'}” delete ho jayegi. Pakka delete karna hai?`
      );
      if (!confirmed) return;
    }

    await remove(item.id);
    if (!items[item.id] && assets) {
      for (const ver of item.files) {
        if (ver.asset) {
          try {
            await assets.remove(ver.asset);
          } catch {
            // Keep app delete successful
          }
        }
      }
    }
  });

  const actions = el('div', 'act');
  actions.append(uploadBtn, delBtn);
  card.append(actions);
  return card;
}

function renderQuotes(view: HTMLElement): void {
  if (folder === null) {
    view.append(el('h2', '', 'Quotation folders'));
    const names = [...new Set([...sites(), ...papers().map((x) => x.place || '')])];
    names.forEach((name) => {
      const count = papers().filter((x) => (x.place || '') === name).length;
      view.append(
        btn(`📁 ${name || 'No site'} (${count})`, 'box wide', () => {
          folder = name;
          saveUiState();
          render();
        })
      );
    });
    if (!names.length && ready) {
      view.append(el('p', 'mute', 'Add a site in Sites to get its folder here.'));
    }
    return;
  }

  view.append(
    btn('‹ All folders', '', () => {
      folder = null;
      saveUiState();
      render();
    }),
    el('h2', '', `📁 ${folder || 'No site'}`)
  );

  const up = btn('⬆️ Upload PDF to Drive', 'primary wide', () => pickPdf(null));
  up.disabled = !assets;
  view.append(up, el('p'), btn('+ Write quotation', 'wide', () => openQuote(null)), el('p'));

  if (!assets && ready) {
    view.append(el('p', 'mute', 'Add VITE_APPS_SCRIPT_URL in .env to enable Google Drive PDF upload.'));
  }

  all()
    .filter((x): x is PdfItem => x.type === 'pdf' && sameSite(x.place || '', folder || ''))
    .forEach((x) => view.append(pdfCard(x)));

  const list = all()
    .filter((x): x is QuoteItem => x.type === 'quote' && sameSite(x.place || '', folder || ''))
    .sort((a, b) => (b.revs.at(-1)?.date ?? '').localeCompare(a.revs.at(-1)?.date ?? ''));

  list.forEach((x) => {
    const n = x.revs.length - 1;
    const rev = x.revs[n];
    if (!rev) return;

    const card = el('div', 'box folder');
    card.append(
      el('b', '', x.name),
      el('p', '', [x.place, rupees(rev.amount), x.status].filter(Boolean).join(', ')),
      el('small', '', `${n ? `Revision ${n}` : 'Original'}, ${dmy(rev.date)}`)
    );
    if (rev.info) card.append(el('p', '', rev.info));

    if (n > 0) {
      const details = el('details');
      details.append(el('summary', '', `Old versions (${n})`));
      for (let i = n - 1; i >= 0; i--) {
        const old = x.revs[i];
        details.append(
          el(
            'p',
            '',
            `${i ? `Revision ${i}` : 'Original'}, ${dmy(old.date)}, ${rupees(old.amount)}${
              old.why ? `\nChange: ${old.why}` : ''
            }\n${old.info}`
          )
        );
      }
      if (rev.why) card.append(el('p', '', `Change: ${rev.why}`));
      card.append(details);
    }

    const actions = el('div', 'act');
    actions.append(
      btn('✏️ Edit', '', () => openQuote(x)),
      btn('🔁 Revise', '', () => openQuote(x, true))
    );
    card.append(actions);
    view.append(card);
  });

  if (!papers().some((x) => sameSite(x.place || '', folder || '')) && ready) {
    view.append(el('p', 'mute', 'No quotations yet.'));
  }
}

// Excel-like Order Sheet helpers
function statusPillClass(val: string): string {
  const v = val.trim().toUpperCase();
  if (v === 'DONE') return 'st-pill st-done';
  if (v === 'PENDING') return 'st-pill st-pending';
  if (v.includes('STOCK')) return 'st-pill st-stock';
  return 'st-pill st-other';
}

function nextOrderStatus(val: string): string {
  const v = val.trim().toUpperCase();
  if (v === 'PENDING') return 'DONE';
  if (v === 'DONE') return 'PENDING';
  return 'DONE';
}

function exportOrdersCsv(rows: OrderItem[]): void {
  const header = ['CLIENT NAME', 'DATE', 'PRODUCT', 'PCS', 'NOS', 'BRAND', 'ORDER', 'STATUS RECEIVED', 'DELIVERY', 'REMARKS'];
  const esc = (s: string) => `"${String(s || '').replace(/"/g, '""')}"`;
  const lines = [
    header.map(esc).join(','),
    ...rows.map((r) =>
      [r.client, r.date, r.product, r.unit, r.nos, r.brand, r.orderStatus, r.statusReceived, r.delivery, r.remarks]
        .map(esc)
        .join(',')
    )
  ];
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `${orderSheet.replace(/\s+/g, '_')}.csv`;
  a.click();
}

function pickExcelImport(): void {
  if (!ready) {
    needAuth();
    return;
  }

  let input = document.getElementById('excelInput') as HTMLInputElement | null;
  if (!input) {
    input = document.createElement('input');
    input.id = 'excelInput';
    input.type = 'file';
    input.accept = '.xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';
    input.hidden = true;
    document.body.append(input);
  }

  input.value = '';
  input.onchange = async () => {
    const file = input?.files?.[0];
    if (!file) return;

    setMessage(`Reading “${file.name}”…`);
    try {
      const parsed = await parseOrderExcelFile(file);
      if (!parsed.length) {
        setMessage('Excel mein koi valid order rows nahi mile. Headers check karein (CLIENT NAME, PRODUCT).');
        return;
      }

      const ok = await confirmAction(
        'Import Excel?',
        `“${file.name}” se ${parsed.length} rows import hongi. Continue karein?`,
        'Yes, import'
      );
      if (!ok) {
        setMessage('');
        return;
      }

      setMessage(`Importing ${parsed.length} rows to Supabase…`);
      await bulkSaveItems(parsed);
      for (const row of parsed) items[row.id] = row;

      orderSheet = parsed[0].sheet;
      render();
      setMessage(`✅ ${parsed.length} Excel rows successfully import ho gayi!`);
    } catch (err) {
      setMessage(`Excel import failed: ${formatError(err)}`);
      console.error('Excel import error:', err);
    }
  };

  input.click();
}

function openOrderDialog(existing: OrderItem | null): void {
  if (!ready) {
    needAuth();
    return;
  }
  const dlg = el('dialog');
  dlg.append(el('h2', '', existing ? 'Edit Order Row' : `Add Row — ${orderSheet}`));

  const mkField = (labelText: string, val: string, placeholder = '') => {
    const lbl = el('label', '', labelText);
    const inp = el('input');
    inp.value = val;
    inp.placeholder = placeholder;
    lbl.append(inp);
    dlg.append(lbl);
    return inp;
  };

  const fClient = mkField('CLIENT NAME', existing?.client || '');
  const fDate = mkField('DATE', existing?.date || dmy(day(0)), 'DD/MM/YYYY');
  const fProduct = mkField('PRODUCT', existing?.product || '');

  const rowUnitNos = el('div', 'row');
  const lUnit = el('label', '', 'PCS / UNIT');
  const fUnit = el('input');
  fUnit.value = existing?.unit || 'PCS';
  lUnit.append(fUnit);
  const lNos = el('label', '', 'NOS / QTY');
  const fNos = el('input');
  fNos.value = existing?.nos || '';
  lNos.append(fNos);
  rowUnitNos.append(lUnit, lNos);
  dlg.append(rowUnitNos);

  const fBrand = mkField('BRAND', existing?.brand || '');
  const fOrder = mkField('ORDER', existing?.orderStatus || 'PENDING', 'PENDING / DONE');
  const fRecv = mkField('STATUS RECEIVED', existing?.statusReceived || 'PENDING', 'PENDING / DONE / IN STOCK');
  const fDeliv = mkField('DELIVERY', existing?.delivery || 'PENDING', 'PENDING / DONE / SELF');
  const fRemarks = mkField('REMARKS', existing?.remarks || '');

  const err = el('p');
  dlg.append(err);

  const acts = el('div', 'row');
  const close = () => {
    dlg.close();
    dlg.remove();
  };

  if (existing) {
    acts.append(
      btn('Delete', '', async () => {
        if (await confirmAction('Delete row?', `“${existing.product || existing.client}” delete karein?`)) {
          close();
          await remove(existing.id);
        }
      })
    );
  }

  acts.append(
    btn('Cancel', '', close),
    btn('Save', 'primary', () => {
      if (!fClient.value.trim() && !fProduct.value.trim()) {
        err.textContent = 'Please enter client name or product.';
        return;
      }
      const next: OrderItem = {
        id: existing ? existing.id : newId(),
        type: 'order',
        sheet: existing ? existing.sheet : orderSheet,
        client: fClient.value.trim(),
        date: fDate.value.trim(),
        product: fProduct.value.trim(),
        unit: fUnit.value.trim() || 'PCS',
        nos: fNos.value.trim(),
        brand: fBrand.value.trim(),
        orderStatus: fOrder.value.trim() || 'PENDING',
        statusReceived: fRecv.value.trim() || 'PENDING',
        delivery: fDeliv.value.trim() || 'PENDING',
        remarks: fRemarks.value.trim()
      };
      close();
      void put(next);
    })
  );
  dlg.append(acts);
  document.body.append(dlg);
  dlg.showModal();
}

function renderOrders(view: HTMLElement): void {
  const sheetNames = [...new Set([...DEFAULT_SHEETS, ...orders().map((o) => o.sheet)])];
  if (!sheetNames.includes(orderSheet)) orderSheet = sheetNames[0];

  const sheetBar = el('div', 'sheet-tabs');
  sheetNames.forEach((s) => {
    sheetBar.append(
      btn(s, s === orderSheet ? 'on' : '', () => {
        orderSheet = s;
        render();
      })
    );
  });
  view.append(sheetBar);

  const q = orderSearch.trim().toLowerCase();
  const sheetRows = orders().filter((o) => o.sheet === orderSheet);
  const filtered = sheetRows.filter((o) => {
    const isAllDone =
      o.orderStatus.toUpperCase() === 'DONE' &&
      o.statusReceived.toUpperCase() === 'DONE' &&
      o.delivery.toUpperCase() === 'DONE';
    if (orderFilter === 'DONE' && !isAllDone) return false;
    if (orderFilter === 'PENDING' && isAllDone) return false;
    if (!q) return true;
    return `${o.client} ${o.date} ${o.product} ${o.brand} ${o.remarks} ${o.orderStatus} ${o.statusReceived} ${o.delivery}`
      .toLowerCase()
      .includes(q);
  });

  const toolbar = el('div', 'order-toolbar');
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Search client, product, brand, remarks…';
  search.value = orderSearch;
  search.oninput = () => {
    orderSearch = search.value;
    render();
  };

  toolbar.append(
    search,
    btn('+ Add Row', 'primary', () => openOrderDialog(null)),
    btn('⬆ Import Excel', '', () => pickExcelImport()),
    btn(`All (${sheetRows.length})`, orderFilter === 'ALL' ? 'on' : '', () => {
      orderFilter = 'ALL';
      render();
    }),
    btn('Pending', orderFilter === 'PENDING' ? 'on' : '', () => {
      orderFilter = 'PENDING';
      render();
    }),
    btn('Done', orderFilter === 'DONE' ? 'on' : '', () => {
      orderFilter = 'DONE';
      render();
    }),
      btn('⬇ CSV', '', () => exportOrdersCsv(filtered)),
    btn('🗑 Delete Sheet', '', () => void deleteOrderSheet(orderSheet))

  );
  view.append(toolbar);

  const wrap = el('div', 'order-wrap');
  const table = el('table', 'order-table');
  const thead = el('thead');
  const hr = el('tr');
  ['CLIENT NAME', 'DATE', 'PRODUCT', 'PCS', 'NOS', 'BRAND', 'ORDER', 'STATUS RECEIVED', 'DELIVERY', 'REMARKS', 'EDIT'].forEach((h) => {
    hr.append(el('th', '', h));
  });
  thead.append(hr);
  table.append(thead);

    const colWidths = loadOrderColWidths();
  const wrap = el('div', 'order-wrap');
  const table = el('table', 'order-table');

  const colgroup = document.createElement('colgroup');
  const colEls: HTMLTableColElement[] = [];
  colWidths.forEach((w) => {
    const col = document.createElement('col');
    col.style.width = `${w}px`;
    colEls.push(col);
    colgroup.append(col);
  });
  table.append(colgroup);

  const thead = el('thead');
  const hr = el('tr');
  const headers = ['CLIENT NAME', 'DATE', 'PRODUCT', 'PCS', 'NOS', 'BRAND', 'ORDER', 'STATUS RECEIVED', 'DELIVERY', 'REMARKS', 'EDIT'];
  headers.forEach((h, idx) => {
    const th = el('th', '', h);
    const resizer = el('div', 'col-resizer');
    resizer.title = 'Drag to resize column';
    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = colWidths[idx];
      resizer.classList.add('resizing');
      resizer.setPointerCapture(e.pointerId);

      const onMove = (ev: PointerEvent) => {
        const nextW = Math.max(44, Math.round(startWidth + (ev.clientX - startX)));
        colWidths[idx] = nextW;
        colEls[idx].style.width = `${nextW}px`;
      };

      const onUp = () => {
        resizer.classList.remove('resizing');
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup', onUp);
        resizer.removeEventListener('pointercancel', onUp);
        saveOrderColWidths(colWidths);
      };

      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup', onUp);
      resizer.addEventListener('pointercancel', onUp);
    });
    th.append(resizer);
    hr.append(th);
  });
  thead.append(hr);
  table.append(thead);

  
  const tbody = el('tbody');
  filtered.forEach((o) => {
    const tr = el('tr');
    tr.append(
      el('td', '', o.client),
      el('td', '', o.date),
      el('td', '', o.product),
      el('td', '', o.unit),
      el('td', '', o.nos),
      el('td', '', o.brand)
    );

    const makeToggleCell = (val: string, field: 'orderStatus' | 'statusReceived' | 'delivery') => {
      const td = el('td');
      const pill = el('span', statusPillClass(val), val || '—');
      pill.title = 'Click to toggle DONE / PENDING';
      pill.onclick = () => void put({ ...o, [field]: nextOrderStatus(val) });
      td.append(pill);
      return td;
    };

    tr.append(
      makeToggleCell(o.orderStatus, 'orderStatus'),
      makeToggleCell(o.statusReceived, 'statusReceived'),
      makeToggleCell(o.delivery, 'delivery'),
      el('td', '', o.remarks)
    );

    const editTd = el('td');
    editTd.append(btn('✏️', '', () => openOrderDialog(o)));
    tr.append(editTd);
    tbody.append(tr);
  });

  if (!filtered.length) {
    const emptyTr = el('tr');
    const emptyTd = el('td', 'mute', 'No rows found. Tap “+ Add Row” or “⬆ Import Excel”.');
    emptyTd.colSpan = 11;
    emptyTr.append(emptyTd);
    tbody.append(emptyTr);
  }

  table.append(tbody);
  wrap.append(table);
  view.append(wrap);
}

function render(): void {
  saveUiState();

  const view = $('view');
  view.replaceChildren();

  $('tHome').className = tab === 'home' ? 'on' : '';
  $('tSites').className = tab === 'sites' ? 'on' : '';
  $('tQuotes').className = tab === 'quotes' ? 'on' : '';
  $('tOrders').className = tab === 'orders' ? 'on' : '';
  $('add').hidden = tab === 'quotes' || tab === 'orders';

  if (tab === 'quotes') {
    renderQuotes(view);
    return;
  }

  if (tab === 'orders') {
    renderOrders(view);
    return;
  }

  if (tab === 'sites' && !site) {
    view.append(el('h2', '', 'Your sites'), btn('+ Add site', 'primary wide', () => openSite(null)), el('p'));
    sites().forEach((s) => {
      const siteTasks = tasks().filter((t) => sameSite(t.site, s));
      const done = siteTasks.filter((t) => t.status === 'Done').length;
      const info = siteInfo(s);
      const card = el('div', 'box folder');
      card.append(el('b', '', `📁 ${s}`));
      if (info.location) card.append(el('p', '', `📍 ${info.location}`));
      card.append(
        el('small', '', `${siteTasks.length - done} left, ${done} done`),
        btn('Open', '', () => {
          site = s;
          filter = 'All';
          searchQuery = '';
          saveUiState();
          render();
        })
      );
      view.append(card);
    });
    return;
  }

  if (site) {
    const topBar = el('div', 'site-top-bar');
    topBar.append(
      el('h2', '', `📁 ${site}`),
      btn('‹ All sites', '', () => {
        site = null;
        filter = 'All';
        searchQuery = '';
        saveUiState();
        render();
      })
    );
    view.append(topBar);
  }

  const mine = tasks().filter((t) => !site || sameSite(t.site, site));
  const count = (f: FilterName): number => mine.filter(matchFilter[f]).length;
  const pickFilter = (f: FilterName) => () => {
    filter = f;
    saveUiState();
    render();
  };

  const stats = el('div', 'row stats');
  (['Pending', 'Running', 'Done'] as FilterName[]).forEach((f) => {
    const b = btn('', filter === f ? 'on' : '', pickFilter(f));
    b.append(el('b', '', count(f)), f);
    stats.append(b);
  });

  const chips = el('div', 'chips');
  (['All', 'Today', 'Tomorrow', 'Late'] as FilterName[]).forEach((f) =>
    chips.append(btn(`${f} ${count(f)}`, filter === f ? 'on' : '', pickFilter(f)))
  );

  const search = el('input');
  search.type = 'search';
  search.placeholder = site
    ? `Search work in ${site}`
    : 'Search all work, sites, quotes, PDFs…';
  search.value = searchQuery;

  const listBox = el('div', 'task-grid');
  const handleSearch = () => {
    searchQuery = search.value;
    renderTaskList(listBox);
  };
  search.addEventListener('input', handleSearch);
  search.addEventListener('search', handleSearch);

  view.append(stats, chips, search, listBox);
  renderTaskList(listBox);

  if (site) {
    const info = siteInfo(site);
    const infoCard = el('div', 'box site-info-card');
    infoCard.append(
      el('b', '', `Site details: ${site}`),
      el('p', '', `📍 ${info.location || 'No location yet'}`),
      el('p', '', info.details || 'No details yet'),
      btn('✏️ Edit site', '', () => openSite(site))
    );
    view.append(infoCard);
  }
}

// Dialogs
function syncSiteDatalist(): void {
  $('siteList').replaceChildren(...sites().map((s) => new Option(s)));
}

function openWork(task: TaskItem | null): void {
  if (!ready) {
    needAuth();
    return;
  }
  editing = task;
  $('wHead').textContent = task ? 'Edit work' : 'Add work';
  $<HTMLInputElement>('fName').value = task ? task.name : '';
  $<HTMLInputElement>('fSite').value = task ? task.site : site || '';
  $<HTMLSelectElement>('fStatus').value = task ? task.status : 'Pending';
  $<HTMLSelectElement>('fPri').value = task ? task.pri : 'Normal';
  $<HTMLInputElement>('fDate').value = task ? task.date : day(0);
  $<HTMLTextAreaElement>('fNote').value = task ? task.note : '';
  syncSiteDatalist();
  $('bDel').hidden = !task;
  $('bDel').textContent = 'Delete';
  $('err').textContent = '';
  $<HTMLDialogElement>('dlg').showModal();
}

function openSite(name: string | null): void {
  if (!ready) {
    needAuth();
    return;
  }
  oldSite = name;
  const info = name ? siteInfo(name) : {};
  $('sHead').textContent = name ? 'Edit site' : 'Add site';
  $<HTMLInputElement>('sName').value = name || '';
  $<HTMLInputElement>('sLoc').value = info.location || '';
  $<HTMLTextAreaElement>('sInfo').value = info.details || '';
  $('sErr').textContent = '';
  $<HTMLDialogElement>('sdlg').showModal();
}

function openQuote(item: QuoteItem | null, revise = false): void {
  if (!ready) {
    needAuth();
    return;
  }
  qOld = item;
  qNew = revise;
  const rev: Partial<QuoteRevision> = item ? item.revs.at(-1) ?? {} : {};
  $('qHead').textContent = revise ? 'Revise quotation' : item ? 'Edit quotation' : 'Add quotation';
  $<HTMLInputElement>('qName').value = item ? item.name : '';
  $<HTMLInputElement>('qPlace').value = item ? item.place : folder || '';
  syncSiteDatalist();
  $<HTMLInputElement>('qDate').value = item && !revise ? rev.date || day(0) : day(0);
  $<HTMLInputElement>('qAmt').value = rev.amount || '';
  $<HTMLSelectElement>('qStatus').value = revise ? 'Draft' : item ? item.status : 'Draft';
  $<HTMLTextAreaElement>('qInfo').value = rev.info || '';
  $<HTMLInputElement>('qWhy').value = item && !revise ? rev.why || '' : '';
  $('qDel').hidden = !item || revise;
  $('qDel').textContent = 'Delete';
  $('qErr').textContent = '';
  $<HTMLDialogElement>('qdlg').showModal();
}

async function remind(force: boolean): Promise<void> {
  const count = tasks().filter((t) => t.status !== 'Done').length;
  if (
    !count ||
    !('Notification' in window) ||
    Notification.permission !== 'granted' ||
    (!force && localStorage.getItem('told') === day(0))
  ) {
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification('Kuldeep’s Worksheet', {
      body: `${count} work items not done`,
      icon: '/icon.png'
    });
    localStorage.setItem('told', day(0));
  } catch {
    // Ignore if SW is not available
  }
}

// Background PDF upload
async function startBackgroundPdfUpload(
  file: File,
  existing: PdfItem | null,
  place: string
): Promise<void> {
  if (!assets) return;

  const jobId = newId();
  uploadJobs.push({
    id: jobId,
    name: file.name,
    percent: 0,
    stage: 'Starting background upload…',
    state: 'running'
  });
  renderUploadBanner();

  try {
    const uploaded = await assets.upload(
      new Blob([file], { type: 'application/pdf' }),
      file.name,
      place || 'No site',
      (percent, stage) => updateUploadJob(jobId, { percent, stage })
    );

    updateUploadJob(jobId, { percent: 96, stage: 'Saving link to Supabase…' });

    const latestExisting = existing ? (items[existing.id] as PdfItem | undefined) ?? existing : null;
    const ver: PdfVersion = {
      asset: uploaded.id,
      url: uploaded.url,
      name: uploaded.name || file.name,
      date: day(0)
    };
    const nextItem: PdfItem = latestExisting
      ? { ...latestExisting, pdf_path: ver.url, files: [...latestExisting.files, ver] }
      : { id: newId(), type: 'pdf', place, pdf_path: ver.url, files: [ver] };

    const ok = await put(nextItem);
    if (ok) {
      updateUploadJob(jobId, { percent: 100, stage: 'Saved to Google Drive!', state: 'done' });
      removeUploadJobLater(jobId, 3500);
    } else {
      updateUploadJob(jobId, {
        percent: 100,
        stage: 'Drive upload OK, lekin Supabase save fail hua.',
        state: 'error'
      });
      removeUploadJobLater(jobId, 8000);
    }
  } catch (err) {
    updateUploadJob(jobId, {
      percent: 100,
      stage: `Failed: ${formatError(err)}`,
      state: 'error'
    });
    removeUploadJobLater(jobId, 9000);
  }
}

// Menu bindings
$('menuBtn').onclick = (e) => {
  e.stopPropagation();
  toggleMenu();
};
document.addEventListener('click', (e) => {
  const wrap = document.querySelector('.menu-wrap');
  if (wrap && !wrap.contains(e.target as Node)) closeMenu();
});

// Event bindings
$('file').onchange = () => {
  const input = $<HTMLInputElement>('file');
  const file = input.files?.[0];
  const existing = pdfTarget;
  const place = folder || '';
  if (!file || !assets) return;

  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    setMessage('Please choose a PDF file.');
    return;
  }

  void startBackgroundPdfUpload(file, existing, place);
};

$('qClose').onclick = () => $<HTMLDialogElement>('qdlg').close();
$('qSave').onclick = () => {
  const name = $<HTMLInputElement>('qName').value.trim();
  if (!name) {
    $('qErr').textContent = 'Please write the client or quotation name.';
    return;
  }
  const rev: QuoteRevision = {
    date: $<HTMLInputElement>('qDate').value || day(0),
    amount: $<HTMLInputElement>('qAmt').value.trim(),
    info: $<HTMLTextAreaElement>('qInfo').value.trim(),
    why: $<HTMLInputElement>('qWhy').value.trim()
  };
  const revs = !qOld ? [rev] : qNew ? [...qOld.revs, rev] : [...qOld.revs.slice(0, -1), rev];
  const item: QuoteItem = {
    id: qOld ? qOld.id : newId(),
    type: 'quote',
    name,
    place: $<HTMLInputElement>('qPlace').value.trim(),
    status: $<HTMLSelectElement>('qStatus').value as QuoteStatus,
    revs
  };
  void put(item);
  $<HTMLDialogElement>('qdlg').close();
};
$('qDel').onclick = async () => {
  if (!qOld) return;
  const target = qOld;
  $<HTMLDialogElement>('qdlg').close();

  if (target.revs.length > 1) {
    const mode = await chooseDeleteMode(
      `Delete “${target.name}”`,
      'Delete latest revision only',
      `Delete ALL revisions (${target.revs.length})`
    );
    if (!mode) return;

    if (mode === 'single') {
      await put({
        ...target,
        revs: target.revs.slice(0, -1)
      });
      return;
    }

    const confirmed = await confirmAction(
      'Confirm delete all',
      `“${target.name}” ke sabhi ${target.revs.length} versions delete ho jayenge. Pakka delete karna hai?`
    );
    if (!confirmed) return;
  } else {
    const confirmed = await confirmAction(
      'Delete quotation?',
      `“${target.name}” delete ho jayega. Pakka delete karna hai?`
    );
    if (!confirmed) return;
  }

  await remove(target.id);
};

$('sClose').onclick = () => $<HTMLDialogElement>('sdlg').close();
$('sSave').onclick = async () => {
  const name = $<HTMLInputElement>('sName').value.trim();
  const from = oldSite;
  if (!name) {
    $('sErr').textContent = 'Please write the site name.';
    return;
  }
  if (name !== from && sites().some((s) => sameSite(s, name))) {
    $('sErr').textContent = 'This site name is already used.';
    return;
  }
  const existing = from ? siteInfo(from) : {};
  const movedTasks = from && name !== from ? tasks().filter((t) => sameSite(t.site, from)) : [];
  if (from) site = name;
  $<HTMLDialogElement>('sdlg').close();

  const saved = await put({
    id: existing.id || newId(),
    type: 'site',
    site: name,
    location: $<HTMLInputElement>('sLoc').value.trim(),
    details: $<HTMLTextAreaElement>('sInfo').value.trim()
  });

  if (saved && from && name !== from) {
    for (const t of movedTasks) await put({ ...t, site: name });
    for (const p of papers().filter((x) => sameSite(x.place, from))) await put({ ...p, place: name });
  }
};

$('add').onclick = () => openWork(null);
$('bClose').onclick = () => $<HTMLDialogElement>('dlg').close();
$('bToday').onclick = () => {
  $<HTMLInputElement>('fDate').value = day(0);
};
$('bTom').onclick = () => {
  $<HTMLInputElement>('fDate').value = day(1);
};
$('bSave').onclick = () => {
  const name = $<HTMLInputElement>('fName').value.trim();
  if (!name) {
    $('err').textContent = 'Please write the work name.';
    return;
  }
  const item: TaskItem = {
    id: editing ? editing.id : newId(),
    type: 'task',
    name,
    site: $<HTMLInputElement>('fSite').value.trim(),
    status: $<HTMLSelectElement>('fStatus').value as WorkStatus,
    pri: $<HTMLSelectElement>('fPri').value as Priority,
    date: $<HTMLInputElement>('fDate').value,
    note: $<HTMLTextAreaElement>('fNote').value.trim()
  };
  void put(item);
  $<HTMLDialogElement>('dlg').close();
};
$('bDel').onclick = () => {
  if (!editing) return;
  if ($('bDel').textContent === 'Delete') {
    $('bDel').textContent = 'Confirm?';
    return;
  }
  void remove(editing.id);
  $<HTMLDialogElement>('dlg').close();
};

$('tHome').onclick = () => {
  tab = 'home';
  site = null;
  filter = 'All';
  searchQuery = '';
  saveUiState();
  render();
};
$('tSites').onclick = () => {
  tab = 'sites';
  site = null;
  filter = 'All';
  searchQuery = '';
  saveUiState();
  render();
};
$('tQuotes').onclick = () => {
  tab = 'quotes';
  site = null;
  folder = null;
  searchQuery = '';
  saveUiState();
  render();
};
$('tOrders').onclick = () => {
  tab = 'orders';
  site = null;
  folder = null;
  searchQuery = '';
  saveUiState();
  render();
};

$('bNotify').onclick = async () => {
  closeMenu();
  if (!('Notification' in window)) {
    setMessage('Install the app first to use reminders.');
    return;
  }
  if ((await Notification.requestPermission()) === 'granted') {
    setMessage('Reminder shows when you open the app.');
    void remind(true);
  }
};

$('bBackup').onclick = () => {
  closeMenu();
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
  a.download = `worksheet-backup-${day(0)}.json`;
  a.click();
};

$('bOut').onclick = async () => {
  closeMenu();
  try {
    await signOut();
  } finally {
    location.reload();
  }
};

$<HTMLDialogElement>('login').oncancel = (e) => e.preventDefault();
$('bLogin').onclick = async () => {
  $('lErr').textContent = '';
  try {
    await signInWithEmail($<HTMLInputElement>('lEmail').value, $<HTMLInputElement>('lPass').value);
    const session = await getSession();
    setProfileLabel(session?.user?.email);
    $<HTMLDialogElement>('login').close();
    startApp();
  } catch (err) {
    $('lErr').textContent = formatError(err);
  }
};

function startApp(): void {
  assets = createDriveAssetProvider();
  void loadData();
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const installBtn = document.getElementById('bInstall') as HTMLButtonElement | null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e as BeforeInstallPromptEvent;
  if (installBtn) installBtn.hidden = false;
});

if (installBtn) {
  installBtn.onclick = async () => {
    closeMenu();
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    installBtn.hidden = true;
  };
}

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  if (installBtn) installBtn.hidden = true;
});

async function init(): Promise<void> {
  loadUiState();
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  if (!isSupabaseConfigured()) {
    setMessage('Supabase config missing. Check .env file.');
    return;
  }
  try {
    const session = await getSession();
    if (session) {
      setProfileLabel(session.user?.email);
      startApp();
    } else {
      setProfileLabel(null);
      setMessage('');
      $<HTMLDialogElement>('login').showModal();
    }
  } catch (err) {
    setMessage(`Connection error: ${formatError(err)}`);
  }

  document.addEventListener('visibilitychange', () => {
    if (
      !document.hidden &&
      ready &&
      !uploadJobs.some((j) => j.state === 'running') &&
      !document.querySelector('dialog[open]')
    ) {
      void loadData();
    }
  });
}

void init();
