import * as XLSX from 'xlsx';
import type { OrderItem } from '../types';
import { newId } from './dom';

function formatCellDate(val: unknown): string {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const dd = String(val.getDate()).padStart(2, '0');
    const mm = String(val.getMonth() + 1).padStart(2, '0');
    const yyyy = val.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }
  return String(val ?? '').trim();
}

function cleanText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  return String(val).trim();
}

function normalizeHeader(h: unknown): string {
  return String(h ?? '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export async function parseOrderExcelFile(file: File): Promise<OrderItem[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const imported: OrderItem[] = [];
 const fileLabel = file.name.replace(/\.(xlsx|xls|csv)$/i, '').trim() || 'Excel';


  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;

    // Read sheet as 2D array to inspect headers cleanly
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: ''
    });

    if (rows.length < 2) continue;

    const headers = (rows[0] || []).map(normalizeHeader);
    const colIndex = (matches: string[]): number =>
      headers.findIndex((h) => matches.some((m) => h.includes(m)));

    const iClient = colIndex(['CLIENT NAME', 'CLIENT']);
    const iDate = colIndex(['DATE']);
    const iProduct = colIndex(['PRODUCT']);
    const iUnit = colIndex(['PCS', 'UNIT']);
    const iNos = colIndex(['NOS', 'QTY']);
    const iBrand = colIndex(['BRAND']);
    const iOrder = colIndex(['ORDER']);
    const iRecv = colIndex(['STATUS RECIVED', 'STATUS RECEIVED', 'RECEIVED', 'RECIVED']);
    const iDeliv = colIndex(['DELIVERY']);
    const iRemarks = colIndex(['REMARKS', 'REMARK']);

    // Skip non-order sheets like Sheet1 (Driver Calculator)
    if (iClient < 0 && iProduct < 0) continue;

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;

      const client = iClient >= 0 ? cleanText(row[iClient]) : '';
      const product = iProduct >= 0 ? cleanText(row[iProduct]) : '';
      if (!client && !product) continue;

       imported.push({
        id: newId(),
        type: 'order',
        sheet: `${fileLabel} · ${sheetName.trim()}`,
        client,
        date: iDate >= 0 ? formatCellDate(row[iDate]) : '',
        product,
        unit: (iUnit >= 0 ? cleanText(row[iUnit]) : '') || 'PCS',
        nos: iNos >= 0 ? cleanText(row[iNos]) : '',
        brand: iBrand >= 0 ? cleanText(row[iBrand]) : '',
        orderStatus: (iOrder >= 0 ? cleanText(row[iOrder]) : '') || 'PENDING',
        statusReceived: (iRecv >= 0 ? cleanText(row[iRecv]) : '') || 'PENDING',
        delivery: (iDeliv >= 0 ? cleanText(row[iDeliv]) : '') || 'PENDING',
        remarks: iRemarks >= 0 ? cleanText(row[iRemarks]) : ''
      });
    }
  }

  return imported;
}
