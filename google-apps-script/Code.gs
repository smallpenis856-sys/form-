// Paste this into Extensions -> Apps Script of the Google Sheet:
// "FIRST NOBLE STEP — Student Registrations" (tab: Registrations)
// Then Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
// and set the Web App URL as VITE_GOOGLE_SHEETS_WEBHOOK_URL.

const SHEET_NAME = 'Registrations';
const REMINDERS_SHEET = 'Reminders';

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

  // 2. Create Google Calendar event with Google Meet (host-only alert, no invite email to student)
  const meetLink = createCalendarEventWithMeet(name, email, data.phone || '', data.reference || '', start);

  // 3. Send immediate confirmation email to student via Gmail
  MailApp.sendEmail({
    to: email,
    subject: 'Interview Confirmed — FIRST NOBLE STEP',
    body:
      'Dear ' + name + ',\n\n' +
      'Your interview with FIRST NOBLE STEP has been confirmed.\n\n' +
      'Date: ' + fullLabel + '\n' +
      'Time: ' + timeStr + '\n' +
      (meetLink ? 'Google Meet Link: ' + meetLink + '\n' : '') +
      'Reference: ' + (data.reference || '') + '\n\n' +
      'Best regards,\nFIRST NOBLE STEP',
  });

  // 4. Queue 1-hour, 15-minute, and exact-time reminder emails
  if (start) {
    queueReminders(ss, data.reference || '', name, email, start, fullLabel, timeStr, meetLink);
  }

  return jsonOut({ ok: true, action: 'interview_booked', meetLink: meetLink });
}

function queueReminders(ss, reference, name, email, start, fullLabel, timeStr, meetLink) {
  let rSheet = ss.getSheetByName(REMINDERS_SHEET);
  if (!rSheet) {
    rSheet = ss.insertSheet(REMINDERS_SHEET);
    rSheet.appendRow(['Reference', 'Name', 'Email', 'StartISO', 'DateLabel', 'Time', 'MeetLink', 'Sent60', 'Sent15', 'Sent0']);
  }
  rSheet.appendRow([
    safeCell(reference),
    safeCell(name),
    safeCell(email),
    start.toISOString(),
    safeCell(fullLabel),
    safeCell(timeStr),
    safeCell(meetLink),
    '',
    '',
    '',
  ]);
}

// Set a 1-minute Time-driven trigger in Apps Script -> Triggers (clock icon) -> Add Trigger -> sendScheduledReminders
function sendScheduledReminders() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rSheet = ss.getSheetByName(REMINDERS_SHEET);
  if (!rSheet || rSheet.getLastRow() < 2) return;

  const now = Date.now();
  const range = rSheet.getRange(2, 1, rSheet.getLastRow() - 1, 10);
  const rows = range.getValues();
  let dirty = false;

  for (let i = 0; i < rows.length; i++) {
    const [ref, name, email, startIso, fullLabel, timeStr, meetLink, sent60, sent15, sent0] = rows[i];
    if (!email || !startIso || (sent60 && sent15 && sent0)) continue;
    const startMs = new Date(startIso).getTime();
    if (isNaN(startMs)) continue;
    const minsLeft = (startMs - now) / 60000;

    if (!sent60 && minsLeft <= 60 && minsLeft > 15) {
      sendReminderMail(email, name, fullLabel, timeStr, meetLink, ref, 'Reminder: Your Interview is in 1 Hour — FIRST NOBLE STEP', 'Your interview with FIRST NOBLE STEP starts in 1 hour.');
      rows[i][7] = 'YES';
      dirty = true;
    } else if (!sent15 && minsLeft <= 15 && minsLeft > 0) {
      sendReminderMail(email, name, fullLabel, timeStr, meetLink, ref, 'Reminder: Your Interview is in 15 Minutes — FIRST NOBLE STEP', 'Your interview with FIRST NOBLE STEP starts in 15 minutes. Please get ready.');
      rows[i][8] = 'YES';
      dirty = true;
    } else if (!sent0 && minsLeft <= 0 && minsLeft > -30) {
      sendReminderMail(email, name, fullLabel, timeStr, meetLink, ref, 'Your Interview is Starting Now — FIRST NOBLE STEP', 'Your interview with FIRST NOBLE STEP is starting now. Please join using the link below.');
      rows[i][9] = 'YES';
      dirty = true;
    }
  }

  if (dirty) range.setValues(rows);
}

function sendReminderMail(email, name, fullLabel, timeStr, meetLink, ref, subject, intro) {
  MailApp.sendEmail({
    to: String(email).trim(),
    subject: subject,
    body:
      'Dear ' + name + ',\n\n' +
      intro + '\n\n' +
      'Date: ' + fullLabel + '\n' +
      'Time: ' + timeStr + '\n' +
      (meetLink ? 'Google Meet Link: ' + meetLink + '\n' : '') +
      'Reference: ' + (ref || '') + '\n\n' +
      'Best regards,\nFIRST NOBLE STEP',
  });
}

function createCalendarEventWithMeet(name, email, phone, reference, start) {
  if (!start) return '';
  const end = new Date(start.getTime() + 20 * 60 * 1000);
  const tz = Session.getScriptTimeZone() || 'Asia/Karachi';
  const desc =
    'Student: ' + name +
    '\nEmail: ' + email +
    '\nPhone: ' + phone +
    '\nRef: ' + reference;

  // Uses Apps Script Advanced Service: Services (+) -> Google Calendar API
  const ev = Calendar.Events.insert(
    {
      summary: 'Interview — ' + name + ' (FIRST NOBLE STEP)',
      description: desc,
      start: { dateTime: Utilities.formatDate(start, tz, "yyyy-MM-dd'T'HH:mm:ssXXX"), timeZone: tz },
      end: { dateTime: Utilities.formatDate(end, tz, "yyyy-MM-dd'T'HH:mm:ssXXX"), timeZone: tz },
      conferenceData: {
        createRequest: {
          requestId: 'fns-' + Date.now(),
          conferenceSolutionKey: { type: 'hangoutsMeet' },
        },
      },
      reminders: { useDefault: true },
    },
    'primary',
    { conferenceDataVersion: 1, sendUpdates: 'none' }
  );
  return (ev && ev.hangoutLink) || '';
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
