import type {
  ItemRecord,
  OrderItem,
  PdfItem,
  PdfVersion,
  Priority,
  QuoteItem,
  QuoteRevision,
  QuoteStatus,
  SiteItem,
  TableName,
  TaskItem,
  WorkStatus,
  WorksheetItem
} from '../types';
import { getSupabaseClient } from './supabase';

const TABLE_BY_TYPE: Record<WorksheetItem['type'], TableName> = {
  site: 'kw_sites',
  task: 'kw_work',
  quote: 'kw_quotes',
  pdf: 'kw_pdfs',
  order: 'kw_orders'
};

const tableIndex: Record<string, TableName> = {};

function asArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function rowToItem(type: WorksheetItem['type'], row: Record<string, unknown>): WorksheetItem {
  const id = String(row.id);

  if (type === 'site') {
    const item: SiteItem = {
      id,
      type: 'site',
      site: String(row.name ?? ''),
      location: String(row.location ?? ''),
      details: String(row.details ?? '')
    };
    return item;
  }

  if (type === 'task') {
    const item: TaskItem = {
      id,
      type: 'task',
      name: String(row.name ?? ''),
      site: String(row.site ?? ''),
      status: (row.status as WorkStatus) || 'Pending',
      pri: (row.priority as Priority) || 'Normal',
      date: String(row.work_date ?? ''),
      note: String(row.note ?? '')
    };
    return item;
  }

  if (type === 'quote') {
    const item: QuoteItem = {
      id,
      type: 'quote',
      name: String(row.name ?? ''),
      place: String(row.site ?? ''),
      status: (row.status as QuoteStatus) || 'Draft',
      revs: asArray<QuoteRevision>(row.revisions)
    };
    return item;
  }

  if (type === 'order') {
    const item: OrderItem = {
      id,
      type: 'order',
      sheet: String(row.sheet_name ?? 'ORDER SHEET 2026'),
      client: String(row.client_name ?? ''),
      date: String(row.order_date ?? ''),
      product: String(row.product ?? ''),
      unit: String(row.unit ?? 'PCS'),
      nos: String(row.nos ?? ''),
      brand: String(row.brand ?? ''),
      orderStatus: String(row.order_status ?? 'PENDING'),
      statusReceived: String(row.status_received ?? 'PENDING'),
      delivery: String(row.delivery_status ?? 'PENDING'),
      remarks: String(row.remarks ?? '')
    };
    return item;
  }

  const files = asArray<PdfVersion>(row.files);
  const item: PdfItem = {
    id,
    type: 'pdf',
    place: String(row.site ?? ''),
    pdf_path: String(row.pdf_path ?? files.at(-1)?.url ?? ''),
    files
  };
  return item;
}

function itemToRow(item: WorksheetItem): Record<string, unknown> {
  const base = {
    id: item.id,
    deleted: false,
    updated_at: new Date().toISOString()
  };

  if (item.type === 'site') {
    return {
      ...base,
      name: item.site,
      location: item.location,
      details: item.details
    };
  }

  if (item.type === 'task') {
    return {
      ...base,
      name: item.name,
      site: item.site,
      status: item.status,
      priority: item.pri,
      work_date: item.date || null,
      note: item.note
    };
  }

  if (item.type === 'quote') {
    return {
      ...base,
      name: item.name,
      site: item.place,
      status: item.status,
      revisions: item.revs
    };
  }

  if (item.type === 'order') {
    return {
      ...base,
      sheet_name: item.sheet,
      client_name: item.client,
      order_date: item.date,
      product: item.product,
      unit: item.unit,
      nos: item.nos,
      brand: item.brand,
      order_status: item.orderStatus,
      status_received: item.statusReceived,
      delivery_status: item.delivery,
      remarks: item.remarks
    };
  }

  return {
    ...base,
    site: item.place,
    files: item.files
  };
}

export async function loadAllItems(): Promise<ItemRecord> {
  const sb = getSupabaseClient();
  const found: ItemRecord = {};

  for (const [type, table] of Object.entries(TABLE_BY_TYPE) as [WorksheetItem['type'], TableName][]) {
    const { data, error } = await sb.from(table).select('*').eq('deleted', false);
    if (error) {
      throw new Error(`${table}: ${error.message}`);
    }
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const item = rowToItem(type, row);
      found[item.id] = item;
      tableIndex[item.id] = table;
    }
  }

  return found;
}

export async function saveItem(item: WorksheetItem): Promise<void> {
  const sb = getSupabaseClient();
  const table = TABLE_BY_TYPE[item.type];
  const row = itemToRow(item);

  const { error } = await sb.from(table).upsert(row);
  if (error) throw error;

  tableIndex[item.id] = table;
}

export async function bulkSaveItems(list: WorksheetItem[]): Promise<void> {
  if (!list.length) return;
  const sb = getSupabaseClient();
  const byTable = new Map<TableName, Record<string, unknown>[]>();

  for (const item of list) {
    const table = TABLE_BY_TYPE[item.type];
    const rows = byTable.get(table) ?? [];
    rows.push(itemToRow(item));
    byTable.set(table, rows);
    tableIndex[item.id] = table;
  }

  // Upsert in chunks of 100 for fast, safe bulk Excel import
  const CHUNK_SIZE = 100;
  for (const [table, rows] of byTable.entries()) {
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const { error } = await sb.from(table).upsert(chunk);
      if (error) throw error;
    }
  }
}

export async function softDeleteItem(id: string, fallbackType?: WorksheetItem['type']): Promise<void> {
  const sb = getSupabaseClient();
  const table = tableIndex[id] ?? (fallbackType ? TABLE_BY_TYPE[fallbackType] : undefined);
  if (!table) {
    throw new Error(`Unknown table for record ID: ${id}`);
  }

  const { error } = await sb
    .from(table)
    .update({ deleted: true, updated_at: new Date().toISOString() })
    .eq('id', id);

  if (error) throw error;
}
