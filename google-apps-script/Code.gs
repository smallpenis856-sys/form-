// Paste this into Extensions -> Apps Script of the Google Sheet:
// "FIRST NOBLE STEP — Student Registrations" (tab: Registrations)
// Then Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
// and set the Web App URL as VITE_GOOGLE_SHEETS_WEBHOOK_URL.

const SHEET_NAME = 'Registrations';
// Fallback static Zoom link (used only if Zoom Server-to-Server OAuth Script Properties are not set).
// For auto-generated Zoom links per interview, add these in Apps Script -> Project Settings -> Script Properties:
//   ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET
const ZOOM_LINK = '';

function safeCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const data = JSON.parse(e.postData.contents);
    if (!data) return jsonOut({ ok: false, error: 'Missing payload' });

    if (data.action === 'book_interview') {
      return handleInterviewBooking(data);
    }

    if (!data.reference || !data.name) {
      return jsonOut({ ok: false, error: 'Missing required fields' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
    const row = [
      safeCell(data.reference),
      safeCell(data.submittedAt),
      safeCell(data.status || 'Form Submitted'),
      safeCell(data.name),
      safeCell(data.email),
      safeCell(data.phone),
      safeCell(data.address),
      safeCell(data.university),
      safeCell(data.institutionCategory),
      Number(data.fee) || '',
      safeCell(data.degree),
      safeCell(data.semester),
      safeCell(data.universityCardFile),
      safeCell(data.issueDate),
      safeCell(data.validTill),
    ];

    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const refs = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < refs.length; i++) {
        if (String(refs[i][0]) === String(data.reference)) {
          sheet.getRange(i + 2, 1, 1, row.length).setValues([row]);
          return jsonOut({ ok: true, action: 'updated', row: i + 2 });
        }
      }
    }

    sheet.appendRow(row);
    return jsonOut({ ok: true, action: 'inserted', row: sheet.getLastRow() });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function handleInterviewBooking(data) {
  const name = safeCell(data.name);
  const email = String(data.email || '').trim();
  const dateStr = String(data.date || '').trim();
  const timeStr = String(data.time || '').trim();
  const fullLabel = String(data.fullLabel || dateStr);

  if (!email) {
    return jsonOut({ ok: false, error: 'Student email is missing.' });
  }

  const start = parseSlotDateTime(dateStr, timeStr);
  const zoomResult = createZoomMeeting(name, start);
  if (zoomResult.error) {
    return jsonOut({ ok: false, error: zoomResult.error });
  }
  const zoomLink = zoomResult.url || ZOOM_LINK;

  // 1. Update status in Google Sheet if reference exists
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const lastRow = sheet.getLastRow();
  if (data.reference && lastRow > 1) {
    const refs = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < refs.length; i++) {
      if (String(refs[i][0]) === String(data.reference)) {
        sheet.getRange(i + 2, 3).setValue('Interview: ' + dateStr + ' ' + timeStr);
        break;
      }
    }
  }

  // 2. Create Google Calendar event (20-minute slot)
  try {
    if (start) {
      const end = new Date(start.getTime() + 20 * 60 * 1000);
      CalendarApp.getDefaultCalendar().createEvent(
        'Interview — ' + name + ' (FIRST NOBLE STEP)',
        start,
        end,
        {
          description:
            'Student: ' + name +
            '\nEmail: ' + email +
            '\nPhone: ' + (data.phone || '') +
            '\nRef: ' + (data.reference || '') +
            (zoomLink ? '\nZoom Link: ' + zoomLink : ''),
          location: zoomLink,
          guests: email,
          sendInvites: true,
        }
      );
    }
  } catch (calErr) {
    Logger.log('Calendar error: ' + calErr);
  }

  // 3. Send confirmation email via Gmail
  MailApp.sendEmail({
    to: email,
    subject: 'Interview Confirmed — FIRST NOBLE STEP',
    body:
      'Dear ' + name + ',\n\n' +
      'Your interview with FIRST NOBLE STEP has been confirmed.\n\n' +
      'Date: ' + fullLabel + '\n' +
      'Time: ' + timeStr + '\n' +
      (zoomLink ? 'Zoom Meeting Link: ' + zoomLink + '\n' : '') +
      'Reference: ' + (data.reference || '') + '\n\n' +
      'Best regards,\nFIRST NOBLE STEP',
  });

  return jsonOut({ ok: true, action: 'interview_booked', zoomLink: zoomLink });
}

function createZoomMeeting(name, startDate) {
  const props = PropertiesService.getScriptProperties();
  const accountId = (props.getProperty('ZOOM_ACCOUNT_ID') || '').trim();
  const clientId = (props.getProperty('ZOOM_CLIENT_ID') || '').trim();
  const clientSecret = (props.getProperty('ZOOM_CLIENT_SECRET') || '').trim();
  if (!accountId || !clientId || !clientSecret) return { url: '', error: '' };

  try {
    const tokenRes = UrlFetchApp.fetch(
      'https://zoom.us/oauth/token?grant_type=account_credentials&account_id=' + encodeURIComponent(accountId),
      {
        method: 'post',
        headers: { Authorization: 'Basic ' + Utilities.base64Encode(clientId + ':' + clientSecret) },
        muteHttpExceptions: true,
      }
    );
    const tokenData = JSON.parse(tokenRes.getContentText());
    if (!tokenData.access_token) {
      return { url: '', error: 'Zoom token error: ' + (tokenData.reason || tokenData.message || tokenRes.getContentText()) };
    }

    const tz = Session.getScriptTimeZone() || 'Asia/Karachi';
    const startTime = startDate
      ? Utilities.formatDate(startDate, tz, "yyyy-MM-dd'T'HH:mm:ss")
      : undefined;

    const meetingRes = UrlFetchApp.fetch('https://api.zoom.us/v2/users/me/meetings', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + tokenData.access_token },
      payload: JSON.stringify({
        topic: 'Interview — ' + name + ' (FIRST NOBLE STEP)',
        type: 2,
        start_time: startTime,
        duration: 20,
        timezone: tz,
      }),
      muteHttpExceptions: true,
    });
    const meetingData = JSON.parse(meetingRes.getContentText());
    if (!meetingData.join_url) {
      return { url: '', error: 'Zoom meeting error: ' + (meetingData.message || meetingRes.getContentText()) };
    }
    return { url: meetingData.join_url, error: '' };
  } catch (err) {
    return { url: '', error: 'Zoom API error: ' + err };
  }
}

function parseSlotDateTime(dateStr, timeStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const t = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(timeStr);
  if (!m || !t) return null;
  let hour = parseInt(t[1], 10);
  const min = parseInt(t[2], 10);
  const ampm = t[3].toUpperCase();
  if (ampm === 'PM' && hour !== 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;
  return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10), hour, min, 0);
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
