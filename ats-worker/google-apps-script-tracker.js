/**
 * Remote Job Hunter — 60-Second Google Sheets Live Tracker (Apps Script Webhook)
 *
 * SETUP (takes 1 minute — zero Google Cloud Console needed!):
 * 1. Create a new Google Sheet named "Remote Job Hunter Tracker".
 * 2. Click Extensions -> Apps Script, delete any starter code, and paste this entire file.
 * 3. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 4. Copy the Web App URL and set it as `GOOGLE_SHEETS_WEBHOOK_URL` in:
 *      - Vercel / Cloudflare Environment Variables, AND
 *      - your local `.env.local` (for ats-worker).
 */

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('Applications') || ss.insertSheet('Applications');

    // Add headers on first write
    if (sheet.getLastRow() === 0 && payload.headers && payload.headers.length > 0) {
      sheet.appendRow(payload.headers);
      sheet.getRange(1, 1, 1, payload.headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }

    if (payload.row && payload.row.length > 0) {
      sheet.appendRow(payload.row);
    }

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, rowCount: sheet.getLastRow() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}
