import { parseVapidConfig } from './webpush.mjs';

function validSourceId(value) {
  return /^[A-Za-z0-9_-]{20,100}$/.test(value ?? '') ? value : '';
}

function instagramInsightsURL(value) {
  try {
    const parsed = new URL(value);
    if (parsed.origin !== 'https://business.facebook.com' || parsed.pathname !== '/latest/insights/overview') return '';
    const business = parsed.searchParams.get('business_id');
    const asset = parsed.searchParams.get('asset_id');
    return /^\d{1,25}$/.test(business ?? '') && /^\d{1,25}$/.test(asset ?? '')
      ? parsed.origin + parsed.pathname + '?business_id=' + business + '&asset_id=' + asset : '';
  } catch {
    return '';
  }
}

function parseOAuth(raw) {
  try {
    const parsed = JSON.parse(raw ?? 'null');
    if (['client_id', 'client_secret', 'refresh_token'].every(k => typeof parsed?.[k] === 'string' && parsed[k])) {
      return parsed;
    }
  } catch {}
  return null;
}

function parseGoogleCalendars(raw) {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed
        .filter(item => typeof item?.id === 'string' && item.id.trim())
        .map(item => ({
          id: item.id.trim(),
          label: String(item.label || '공식 캘린더').trim().slice(0, 60),
          type: item.type === 'personal' ? 'personal' : 'official',
          memberName: String(item.memberName || '').trim().slice(0, 60),
        }));
    }
  } catch {}
  return trimmed.split(',').map(s => s.trim()).filter(Boolean).map(id => ({
    id, label: 'Google Calendar', type: 'official', memberName: '',
  }));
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
  const externalSheets = {
    donors: { spreadsheetId: validSourceId(env.GOOGLE_DONORS_SPREADSHEET_ID), tab: (env.GOOGLE_DONORS_SHEET_TAB ?? '').trim() },
    donations: { spreadsheetId: validSourceId(env.GOOGLE_DONATIONS_SPREADSHEET_ID), tab: (env.GOOGLE_DONATIONS_SHEET_TAB ?? '').trim() },
    finance: {
      spreadsheetId: validSourceId(env.GOOGLE_FINANCE_SPREADSHEET_ID) || spreadsheets.receipts,
      tab: (env.GOOGLE_FINANCE_SHEET_TAB ?? '').trim(),
    },
    work: { spreadsheetId: validSourceId(env.GOOGLE_WORK_SPREADSHEET_ID), tab: (env.GOOGLE_WORK_SHEET_TAB ?? '').trim() },
  };

  let sheets;
  try { sheets = JSON.parse(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON ?? 'null'); } catch {}
  const oauth = parseOAuth(env.GOOGLE_WORKSPACE_OAUTH_JSON);
  const hasServiceAccount = typeof sheets?.client_email === 'string' && typeof sheets?.private_key === 'string';
  const google = hasServiceAccount || oauth
    ? { sheets, oauth, spreadsheets, receiptFolder: validSourceId(env.GOOGLE_RECEIPTS_FOLDER_ID) } : null;
  const gmail = {
    komked: parseOAuth(env.GOOGLE_GMAIL_OAUTH_JSON),
    house: parseOAuth(env.GOOGLE_HOUSE_GMAIL_OAUTH_JSON),
  };
  const googleCalendars = parseGoogleCalendars(env.GOOGLE_CALENDAR_IDS);
  const skill = env.OPS_DONOR_SKILL?.trim();
  const donorSkill = /^[a-z0-9][a-z0-9:_-]{0,99}$/i.test(skill ?? '') ? skill : '';

  const webPush = parseVapidConfig(env);
  return {
    supabase: { url, key },
    google,
    spreadsheets,
    externalSheets,
    gmail,
    googleCalendars,
    donorSkill,
    instagramInsights: instagramInsightsURL(env.OPS_INSTAGRAM_INSIGHTS_URL),
    webPush,
  };
}
