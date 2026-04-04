// lib/sheets-sync.js — Async write-behind to Google Sheets (Phase 1)
// Sheets is no longer in the critical path — Postgres is source of truth.
// These functions are fire-and-forget: if Sheets fails, nothing breaks.
import { getSheetsClient, SHEET_ID, JOBS_COL, DRIVERS_COL } from './sheets.js';

export async function syncJobToSheets(job) {
  try {
    const sheets = await getSheetsClient();
    const result = await sheets.spreadsheets.values.get({
      spreadsheetId: SHEET_ID,
      range: 'jobs!A:O',
    });
    const rows = (result.data.values || []).slice(1);
    const idx = rows.findIndex(r => r[JOBS_COL.job_token] === job.job_token);
    if (idx !== -1) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID,
        range: `jobs!N${idx + 2}`,  // col N = status
        valueInputOption: 'RAW',
        requestBody: { values: [[job.status]] },
      });
    }
  } catch (err) {
    console.warn('[sheets-sync] syncJobToSheets failed:', err.message);
    // Non-critical — Postgres is source of truth
  }
}

export async function syncDriverStatusToSheets(phone, status) {
  try {
    const sheets = await getSheetsClient();
    const result = await sheets.spreadsheets.values.get({
      spreadsheetId: SHEET_ID,
      range: 'drivers!A:H',
    });
    const rows = (result.data.values || []).slice(1);
    const idx = rows.findIndex(r => r[DRIVERS_COL.phone_number] === phone);
    if (idx !== -1) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID,
        range: `drivers!E${idx + 2}`,  // col E = status
        valueInputOption: 'RAW',
        requestBody: { values: [[status]] },
      });
    }
  } catch (err) {
    console.warn('[sheets-sync] syncDriverStatusToSheets failed:', err.message);
  }
}
