import './styles/main.css';
import { createDriveAssetProvider } from './api/drive';
import { loadAllItems, saveItem, softDeleteItem } from './api/repository';
import { getSession, signInWithEmail, signOut } from './api/supabase';
import { isSupabaseConfigured } from './config';
import type {
  AssetProvider,
  FilterName,
  ItemRecord,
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

// Persistent UI state key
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

// Load & save last open view
function loadUiState(): void {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<UiState>;
    const validTabs: TabName[] = ['home', 'sites', 'quotes'];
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

// Upload progress banner (created once at top of <main>)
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

function renderTaskList(box: HTMLElement): void {
  const filtered = tasks().filter(
    (t) =>
      (!site || sameSite(t.site, site)) &&
      matchFilter[filter](t) &&
      `${t.name} ${t.site} ${t.note}`.toLowerCase().includes(searchQuery)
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
    p.append(a, el('br'), el('small', '', `${i ? `Revision ${i}` : 'Original'}, ${dmy(ver.date)} · Opens in Drive`));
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
    if (delBtn.textContent === 'Delete') {
      delBtn.textContent = 'Delete all versions?';
      return;
    }
    await remove(item.id);
    if (!items[item.id] && assets) {
      for (const ver of item.files) {
        if (ver.asset) {
          try {
            await assets.remove(ver.asset);
          } catch {
            // Keep app delete successful even if Drive trash call fails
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

function render(): void {
  saveUiState();

  const view = $('view');
  view.replaceChildren();

  $('tHome').className = tab === 'home' ? 'on' : '';
  $('tSites').className = tab === 'sites' ? 'on' : '';
  $('tQuotes').className = tab === 'quotes' ? 'on' : '';
  $('add').hidden = tab === 'quotes';

  if (tab === 'quotes') {
    renderQuotes(view);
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
    const info = siteInfo(site);
    const box = el('div', 'box');
    box.append(
      el('p', '', `📍 ${info.location || 'No location yet'}`),
      el('p', '', info.details || 'No details yet'),
      btn('✏️ Edit site', '', () => openSite(site))
    );
    view.append(
      el('h2', '', `📁 ${site}`),
      box,
      btn('‹ All sites', '', () => {
        site = null;
        filter = 'All';
        saveUiState();
        render();
      })
    );
  }

  // Strictly scoped to the open site when `site` is set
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
  search.placeholder = site ? `Search work in ${site}` : 'Search work or site';
  search.value = searchQuery;

  const listBox = el('div');
  search.oninput = () => {
    searchQuery = search.value.toLowerCase();
    renderTaskList(listBox);
  };

  view.append(stats, chips, search, listBox);
  renderTaskList(listBox);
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

// Background PDF upload (never blocks navigation or editing)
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

    // Read latest version of the item in case user navigated or updated while uploading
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

  // Fire-and-forget: user can immediately keep using the app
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
$('qDel').onclick = () => {
  if (!qOld) return;
  if ($('qDel').textContent === 'Delete') {
    $('qDel').textContent = 'Delete all versions?';
    return;
  }
  void remove(qOld.id);
  $<HTMLDialogElement>('qdlg').close();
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
  saveUiState();
  render();
};

$('bNotify').onclick = async () => {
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
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
  a.download = `worksheet-backup-${day(0)}.json`;
  a.click();
};

$('bOut').onclick = async () => {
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
    if (session) startApp();
    else {
      setMessage('');
      $<HTMLDialogElement>('login').showModal();
    }
  } catch (err) {
    setMessage(`Connection error: ${formatError(err)}`);
  }

  document.addEventListener('visibilitychange', () => {
    // Don't interrupt active background PDF uploads when switching back to the app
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
