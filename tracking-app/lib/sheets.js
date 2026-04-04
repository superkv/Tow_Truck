import { google } from 'googleapis';

export const SHEET_ID = '1HjaDLu-cTK-I1npLv4kyAvzdnRbG-ggYIKJWCZ5WGCE';

// drivers tab column indices (0-based)
export const DRIVERS_COL = {
  driver_name:  0,
  phone_number: 1,
  expected_lat: 2,
  expected_lng: 3,
  status:       4,
  pin:          5,
  push_token:   6,
  last_gps_at:  7,
};

// jobs tab column indices (0-based)
export const JOBS_COL = {
  job_token:      0,
  call_id:        1,
  customer_name:  2,
  customer_phone: 3,
  issue_type:     4,
  urgency:        5,
  customer_lat:   6,
  customer_lng:   7,
  driver_name:    8,
  driver_phone:   9,
  driver_lat:    10,
  driver_lng:    11,
  eta_minutes:   12,
  status:        13,
  created_at:    14,
};

export async function getSheetsClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const authClient = await auth.getClient();
  return google.sheets({ version: 'v4', auth: authClient });
}

// Returns all rows (excluding header) from a tab as arrays
export async function getSheetRows(sheets, tab, range) {
  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${tab}!${range}`,
  });
  const rows = result.data.values || [];
  return rows.slice(1); // skip header row
}
