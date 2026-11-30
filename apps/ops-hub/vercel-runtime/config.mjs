function validSourceId(value) {
  return /^[A-Za-z0-9_-]{20,100}$/.test(value ?? '') ? value : '';
}

export function readDeploymentConfig(env) {
  const allowedUrl = /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/;
  const url = env.OPS_SUPABASE_URL?.trim() ?? '';
  const key = env.OPS_SUPABASE_GATEWAY_KEY?.trim() ?? '';
  if (!allowedUrl.test(url) || !/^[a-f0-9]{64}$/.test(key)) return null;

  const spreadsheets = {
    calendar: validSourceId(env.GOOGLE_CALENDAR_SPREADSHEET_ID),
    channels: validSourceId(env.GOOGLE_CHANNELS_SPREADSHEET_ID),
    receipts: validSourceId(env.GOOGLE_RECEIPTS_SPREADSHEET_ID),
  };
  let sheets;
  try { sheets = JSON.parse(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON ?? 'null'); } catch {}
  const google = typeof sheets?.client_email === 'string' && typeof sheets?.private_key === 'string'
    ? { sheets, spreadsheets, receiptFolder: validSourceId(env.GOOGLE_RECEIPTS_FOLDER_ID) } : null;

  return { supabase: { url, key }, google, spreadsheets };
}
