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
  let oauth;
  try { sheets = JSON.parse(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON ?? 'null'); } catch {}
  try { oauth = JSON.parse(env.GOOGLE_WORKSPACE_OAUTH_JSON ?? 'null'); } catch {}
  const hasServiceAccount = typeof sheets?.client_email === 'string' && typeof sheets?.private_key === 'string';
  const hasOAuth = ['client_id', 'client_secret', 'refresh_token'].every(key => typeof oauth?.[key] === 'string' && oauth[key]);
  const google = hasServiceAccount || hasOAuth
    ? { sheets, oauth: hasOAuth ? oauth : null, spreadsheets, receiptFolder: validSourceId(env.GOOGLE_RECEIPTS_FOLDER_ID) } : null;
  const skill = env.OPS_DONOR_SKILL?.trim();
  const donorSkill = /^[a-z0-9][a-z0-9:_-]{0,99}$/i.test(skill ?? '') ? skill : '';

  return { supabase: { url, key }, google, spreadsheets, donorSkill, instagramInsights: instagramInsightsURL(env.OPS_INSTAGRAM_INSIGHTS_URL) };
}
