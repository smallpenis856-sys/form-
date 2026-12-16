const SHEET_NAME = 'Registrations';
const REMINDERS_SHEET = 'Reminders';

function doGet(e) {
  const dateStr = String((e && e.parameter && e.parameter.date) || '').trim();
  if (!dateStr) return jsonOut({ ok: true, unavailable: [] });
  return jsonOut({ ok: true, unavailable: getBookedTimesForDate(dateStr) });
}

function getBookedTimesForDate(dateStr) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const lastRow = sheet.getLastRow();
  const booked = {};
  const prefix = 'Interview: ' + dateStr + ' ';
  if (lastRow > 1) {
    const statuses = sheet.getRange(2, 3, lastRow - 1, 1).getValues();
    for (let i = 0; i < statuses.length; i++) {
      const s = String(statuses[i][0] || '').trim();
      if (s.indexOf(prefix) === 0) {
        const t = s.slice(prefix.length).trim();
        if (t) booked[t] = true;
      }
    }
  }
  return Object.keys(booked);
}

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

  const booked = getBookedTimesForDate(dateStr);
  if (booked.indexOf(timeStr) !== -1) {
    return jsonOut({ ok: false, error: 'This slot is already booked. Please choose another time.' });
  }

  const start = parseSlotDateTime(dateStr, timeStr);
  const shortDate = formatShortDate(start, fullLabel);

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

  // 3. Send immediate HTML confirmation email to student via Gmail
  sendInterviewEmail(
    email,
    name,
    shortDate,
    timeStr,
    meetLink,
    data.reference || '',
    'Your interview invitation — ' + shortDate + ' · ' + timeStr + ' | First Noble Step',
    'Your interview invitation.',
    'Your next step<br>starts here.',
    'We are pleased to invite you to an interview with First Noble Step. We look forward to learning more about you, your interests, and your experience.',
    'full'
  );

  // 4. Queue 1-hour, 15-minute, and exact-time reminder emails
  if (start) {
    queueReminders(ss, data.reference || '', name, email, start, shortDate, timeStr, meetLink);
  }

  return jsonOut({ ok: true, action: 'interview_booked', meetLink: meetLink });
}

function queueReminders(ss, reference, name, email, start, shortDate, timeStr, meetLink) {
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
    safeCell(shortDate),
    safeCell(timeStr),
    safeCell(meetLink),
    '',
    '',
    '',
  ]);
}

function sendScheduledReminders() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rSheet = ss.getSheetByName(REMINDERS_SHEET);
  if (!rSheet || rSheet.getLastRow() < 2) return;

  const now = Date.now();
  const range = rSheet.getRange(2, 1, rSheet.getLastRow() - 1, 10);
  const rows = range.getValues();
  let dirty = false;

  for (let i = 0; i < rows.length; i++) {
    const [ref, name, email, startIso, dateLabel, timeStr, meetLink, sent60, sent15, sent0] = rows[i];
    if (!email || !startIso || (sent60 && sent15 && sent0)) continue;
    const startMs = new Date(startIso).getTime();
    if (isNaN(startMs)) continue;
    const minsLeft = (startMs - now) / 60000;

    if (!sent60 && minsLeft <= 60 && minsLeft > 15) {
      sendInterviewEmail(
        email, name, dateLabel, timeStr, meetLink, ref,
        'Reminder: Your interview starts in 1 hour — First Noble Step',
        'Interview reminder · 1 hour left.',
        'Starting in<br>one hour.',
        'This is a reminder that your interview with First Noble Step starts in 1 hour. Please make sure your camera, microphone, and internet connection are ready.',
        'time_only'
      );
      rows[i][7] = 'YES';
      dirty = true;
    } else if (!sent15 && minsLeft <= 15 && minsLeft > 0) {
      sendInterviewEmail(
        email, name, dateLabel, timeStr, meetLink, ref,
        'Reminder: Your interview starts in 15 minutes — First Noble Step',
        'Interview reminder · 15 minutes left.',
        'Almost time<br>to join.',
        'Your interview with First Noble Step starts in 15 minutes. Please get ready and join on time using the button below.',
        'link_only'
      );
      rows[i][8] = 'YES';
      dirty = true;
    } else if (!sent0 && minsLeft <= 0 && minsLeft > -30) {
      sendInterviewEmail(
        email, name, dateLabel, timeStr, meetLink, ref,
        'Your interview is starting now — First Noble Step',
        'Your interview is starting now.',
        'We are ready<br>for you.',
        'Your interview with First Noble Step is starting now. Please join the meeting right away using the button below.',
        'link_only'
      );
      rows[i][9] = 'YES';
      dirty = true;
    }
  }

  if (dirty) range.setValues(rows);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortDate(start, fallback) {
  if (!start || isNaN(start.getTime())) return String(fallback || '');
  const tz = Session.getScriptTimeZone() || 'Asia/Karachi';
  return Utilities.formatDate(start, tz, 'EEE, d MMM');
}

function sendInterviewEmail(email, name, dateLabel, timeStr, meetLink, ref, subject, eyebrow, headlineHtml, intro, detailMode) {
  const mode = detailMode || 'full';
  const safeName = escapeHtml(name);
  const safeDate = escapeHtml(dateLabel);
  const safeTime = escapeHtml(timeStr);
  const safeMeet = escapeHtml(meetLink || '');
  const logoUrl = 'https://form-ebon-chi.vercel.app/images/fieldwork-mark.png';

  let detailsHtml = '';
  if (mode === 'full') {
    detailsHtml =
      '<div style="margin:28px 0 24px;border-top:1px solid #e8ece9;">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:15px;">' +
          '<tr><td style="padding:12px 0;border-bottom:1px solid #e8ece9;color:#777b80;">Candidate</td><td style="padding:12px 0;border-bottom:1px solid #e8ece9;text-align:right;font-weight:600;color:#1d1d1f;">' + safeName + '</td></tr>' +
          '<tr><td style="padding:12px 0;border-bottom:1px solid #e8ece9;color:#777b80;">Date</td><td style="padding:12px 0;border-bottom:1px solid #e8ece9;text-align:right;font-weight:600;color:#1d1d1f;">' + safeDate + '</td></tr>' +
          '<tr><td style="padding:12px 0;border-bottom:1px solid #e8ece9;color:#777b80;">Time</td><td style="padding:12px 0;border-bottom:1px solid #e8ece9;text-align:right;font-weight:600;color:#1d1d1f;">' + safeTime + '</td></tr>' +
        '</table>' +
      '</div>';
  } else if (mode === 'time_only') {
    detailsHtml =
      '<div style="margin:28px 0 24px;border-top:1px solid #e8ece9;">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:15px;">' +
          '<tr><td style="padding:12px 0;border-bottom:1px solid #e8ece9;color:#777b80;">Time</td><td style="padding:12px 0;border-bottom:1px solid #e8ece9;text-align:right;font-weight:600;color:#1d1d1f;">' + safeTime + '</td></tr>' +
        '</table>' +
      '</div>';
  }

  const htmlBody =
    '<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Arial,sans-serif;">' +
    '<div style="max-width:640px;margin:0 auto;padding:32px 24px 56px;">' +
      '<p style="margin:0;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;">' + escapeHtml(eyebrow) + '</p>' +
      '<div style="margin-top:24px;"><img src="' + logoUrl + '" alt="First Noble Step" width="44" style="display:block;width:44px;height:auto;border:0;"></div>' +
      '<h1 style="margin:20px 0 0;font-size:38px;line-height:1.08;font-weight:700;letter-spacing:-0.035em;color:#1d1d1f;">' + headlineHtml + '</h1>' +
      '<div style="margin-top:24px;color:#777b80;font-size:17px;line-height:1.55;">' +
        '<p style="margin:0 0 14px;">Hello ' + safeName + ',</p>' +
        '<p style="margin:0;">' + escapeHtml(intro) + '</p>' +
      '</div>' +
      detailsHtml +
      (safeMeet
        ? '<div style="margin-top:28px;"><a href="' + safeMeet + '" style="display:inline-block;background:#086b35;color:#ffffff;text-decoration:none;font-size:17px;font-weight:600;padding:15px 28px;border-radius:999px;">Online Meeting Link</a></div>'
        : '') +
      '<div style="margin-top:56px;padding-top:20px;border-top:1px solid #e8ece9;color:#8a8f8b;font-size:13px;line-height:1.6;">' +
        '<p style="margin:0;">First Noble Step Private Limited</p>' +
        '<p style="margin:4px 0 0;">129 CCA-3, Block-X, DHA Phase 7, Lahore, Pakistan</p>' +
        '<p style="margin:4px 0 0;">support@firstnoblestep.com &middot; firstnoblestep.com</p>' +
      '</div>' +
      '<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#ffffff;">' + escapeHtml(ref || '') + ' ' + Date.now() + '</div>' +
    '</div></body></html>';

  const plainDetails =
    mode === 'full'
      ? 'Date: ' + dateLabel + '\nTime: ' + timeStr + '\n'
      : mode === 'time_only'
        ? 'Time: ' + timeStr + '\n'
        : '';

  MailApp.sendEmail({
    to: String(email).trim(),
    subject: subject,
    body:
      'Hello ' + name + ',\n\n' +
      intro + '\n\n' +
      plainDetails +
      (meetLink ? 'Online Meeting Link: ' + meetLink + '\n' : '') + '\n' +
      'First Noble Step Private Limited',
    htmlBody: htmlBody,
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
