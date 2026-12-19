/**
 * First Noble Step Private Limited — Interview Scheduling, Reminders & Self-Serve Reschedule
 * Production Google Apps Script (Code.gs)
 */

const CONFIG = {
  COMPANY_NAME: 'First Noble Step Private Limited',
  TIMEZONE: 'Asia/Karachi',
  ALERT_EMAIL: 'fns.compliance@gmail.com',
  SUPPORT_EMAIL: 'support@firstnoblestep.com',
  LOGO_URL: 'https://form-ebon-chi.vercel.app/images/fieldwork-mark.png',
  // Leave blank to auto-detect via ScriptApp.getService().getUrl(), or paste your /exec URL to override
  WEB_APP_URL: '',

  SHEETS: {
    REGISTRATIONS: 'Registrations',
    REMINDERS: 'Reminders',
    RUN_LOGS: 'RunLogs',
  },

  // Scheduling rules (strictly Asia/Karachi PKT, UTC+5)
  ALLOWED_DAYS: [1, 2, 3, 4, 5, 6], // 1=Mon ... 6=Sat (Sunday=0 is strictly blocked)
  SLOT_DURATION_MINUTES: 20,
  UPCOMING_DAYS_COUNT: 5,
  MAX_RESCHEDULES: 2,
  WEEKDAY_SLOTS: [
    '12:00 PM', '12:20 PM', '12:40 PM',
    '1:00 PM', '1:20 PM', '1:40 PM',
    '2:00 PM', '2:20 PM', '2:40 PM',
    '3:00 PM', '3:20 PM', '3:40 PM',
    '4:00 PM', '4:20 PM', '4:40 PM',
  ],
  SATURDAY_SLOTS: [
    '12:00 PM', '12:20 PM', '12:40 PM',
    '1:00 PM', '1:20 PM', '1:40 PM',
    '2:00 PM', '2:20 PM', '2:40 PM',
    '3:00 PM', '3:20 PM', '3:40 PM',
    '4:00 PM',
  ],
  // Friday Jummah blackout: 13:00–14:30 PKT (1:00 PM – 2:30 PM), starting Mon 2026-12-21
  JUMMAH_BLACKOUT: {
    DAY: 5, // Friday
    START_MIN: 13 * 60,      // 13:00 PKT
    END_MIN: 14 * 60 + 30,   // 14:30 PKT
    START_ISO: '2026-12-21',
  },

  // Reliability & alerting
  LOCK_TIMEOUT_MS: 20000,
  MAX_RETRIES: 3,
  RETRY_BASE_MS: 1000,
  ALERT_COOLDOWN_MINUTES: 60,
  ERROR_ALERT_THRESHOLD: 2,
};

const REMINDERS_HEADERS = [
  'Reference', 'Name', 'Email', 'StartISO', 'DateLabel',
  'Time', 'MeetLink', 'Sent60', 'Sent15', 'Sent0',
  'RescheduleToken', 'RescheduleCount',
];

const RUN_LOGS_HEADERS = [
  'Timestamp PKT', 'Function', 'Reference', 'Status',
  'Attempts', 'ErrorMessage', 'DurationMs',
];

/* ============================================================================
 * WEB APP ENTRY POINTS: doGet & doPost
 * ========================================================================== */

function doGet(e) {
  const params = (e && e.parameter) || {};

  // 1. Self-serve candidate reschedule page: ?ref=<Reference>&token=<RescheduleToken>
  if (params.ref || params.token) {
    return renderReschedulePage(String(params.ref || '').trim(), String(params.token || '').trim());
  }

  // 2. Existing JSON availability endpoint for the registration web app: ?date=YYYY-MM-DD
  const dateStr = String(params.date || '').trim();
  if (!dateStr) return jsonOut({ ok: true, unavailable: [] });
  return jsonOut({ ok: true, unavailable: getBookedTimesForDate(dateStr) });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    return jsonOut({ ok: false, error: 'Server is busy. Please try again in a moment.' });
  }
  try {
    const raw = (e && e.postData && e.postData.contents) || '';
    const data = raw ? JSON.parse(raw) : (e && e.parameter) || null;
    if (!data) return jsonOut({ ok: false, error: 'Missing payload' });

    if (data.action === 'book_interview') {
      return handleInterviewBooking(data);
    }
    if (data.action === 'reschedule_interview') {
      return jsonOut(processRescheduleInternal(data.ref, data.token, data.date, data.time));
    }

    if (!data.reference || !data.name) {
      return jsonOut({ ok: false, error: 'Missing required fields' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.SHEETS.REGISTRATIONS) || ss.getSheets()[0];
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
      const refs = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      for (let i = 0; i < refs.length; i++) {
        if (String(refs[i][0]).trim() === String(data.reference).trim()) {
          sheet.getRange(i + 2, 1, 1, row.length).setValues([row]);
          return jsonOut({ ok: true, action: 'updated', row: i + 2 });
        }
      }
    }

    sheet.appendRow(row);
    return jsonOut({ ok: true, action: 'inserted', row: sheet.getLastRow() });
  } catch (err) {
    logRun('doPost', '', 'ERROR', 1, String(err), 0);
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * INTERVIEW BOOKING (STEP 2 FROM REGISTRATION APP)
 * ========================================================================== */

function handleInterviewBooking(data) {
  const startedAt = Date.now();
  const ref = String(data.reference || '').trim();
  const name = safeCell(data.name);
  const email = String(data.email || '').trim();
  const dateStr = String(data.date || '').trim();
  const timeStr = normalizeTimeString(String(data.time || '').trim());
  const fullLabel = String(data.fullLabel || dateStr);

  if (!email) {
    return jsonOut({ ok: false, error: 'Student email is missing.' });
  }

  if (isSlotBlockedBySchedule(dateStr, timeStr)) {
    return jsonOut({ ok: false, error: 'Interviews are only available Monday to Saturday (excluding Friday 1:00 PM – 2:30 PM PKT). Please choose another slot.' });
  }

  const booked = getBookedTimesForDate(dateStr);
  if (booked.indexOf(timeStr) !== -1) {
    return jsonOut({ ok: false, error: 'This slot is already booked. Please choose another time.' });
  }

  const start = parseSlotDateTime(dateStr, timeStr);
  if (!start) {
    return jsonOut({ ok: false, error: 'Invalid date or time slot.' });
  }
  const shortDate = formatShortDate(start, fullLabel);
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Update status in Registrations
  updateRegistrationStatus(ss, ref, 'Interview: ' + dateStr + ' ' + timeStr);

  // 2. Create Google Calendar event with Google Meet (host-only alert, no invite email to student)
  const meetLink = createCalendarEventWithMeet(name, email, data.phone || '', ref, start);

  // 3. Queue 1-hour, 15-minute, and exact-time reminders with RescheduleToken
  const token = Utilities.getUuid();
  queueReminders(ss, ref, name, email, start, shortDate, timeStr, meetLink, token);

  // 4. Send immediate HTML confirmation email to student
  sendInterviewEmail({
    email: email,
    name: name,
    dateLabel: shortDate,
    timeStr: timeStr,
    meetLink: meetLink,
    ref: ref,
    subject: 'Your interview invitation — ' + shortDate + ' · ' + timeStr + ' | First Noble Step',
    eyebrow: 'Your interview invitation.',
    headlineHtml: 'Your next step<br>starts here.',
    intro: 'We are pleased to invite you to an interview with First Noble Step. We look forward to learning more about you, your interests, and your experience.',
    detailMode: 'full',
    rescheduleUrl: '',
  });

  logRun('handleInterviewBooking', ref, 'OK', 1, '', Date.now() - startedAt);
  return jsonOut({ ok: true, action: 'interview_booked', meetLink: meetLink });
}

/* ============================================================================
 * SCHEDULED REMINDERS (TIME-BASED TRIGGER — LOCKED, RETRIED & LOGGED)
 * ========================================================================== */

function sendScheduledReminders() {
  const runStart = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    logRun('sendScheduledReminders', '', 'SKIPPED_LOCK', 0, 'Another run is already in progress', Date.now() - runStart);
    return;
  }

  let sentCount = 0;
  let errorCount = 0;
  const errorMessages = [];

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const rSheet = ensureRemindersSchema(ss);
    const lastRow = rSheet.getLastRow();
    if (lastRow < 2) {
      logRun('sendScheduledReminders', '', 'OK_EMPTY', 0, '', Date.now() - runStart);
      return;
    }

    const numRows = lastRow - 1;
    const rawValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getValues();
    const displayValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getDisplayValues();
    const now = Date.now();

    for (let i = 0; i < numRows; i++) {
      const rowNum = i + 2;
      const rowStart = Date.now();

      const ref = String(displayValues[i][0] || '').trim();
      const name = String(displayValues[i][1] || '').trim();
      const email = String(displayValues[i][2] || '').trim();
      const startIso = String(displayValues[i][3] || rawValues[i][3] || '').trim();
      const rawDateLabel = displayValues[i][4];
      const rawTimeVal = rawValues[i][5];
      const displayTime = String(displayValues[i][5] || '').trim();
      const meetLink = String(displayValues[i][6] || '').trim();
      const sent60 = String(displayValues[i][7] || '').trim();
      const sent15 = String(displayValues[i][8] || '').trim();
      const sent0 = String(displayValues[i][9] || '').trim();
      let token = String(displayValues[i][10] || '').trim();

      if (!email || !startIso || (sent60 && sent15 && sent0)) continue;

      const startDate = new Date(startIso);
      const startMs = startDate.getTime();
      if (isNaN(startMs)) continue;

      // Auto-backfill RescheduleToken if missing on older rows
      if (!token) {
        token = Utilities.getUuid();
        rSheet.getRange(rowNum, 11).setValue(token);
      }

      // Strict PKT formatting — eliminates the 1899 Date bug completely
      const cleanDateLabel = formatShortDate(startDate, rawDateLabel);
      const cleanTimeStr = formatTimePKT(rawTimeVal, displayTime, startDate);

      const minsLeft = (startMs - now) / 60000;
      let reminderSpec = null;

      if (!sent60 && minsLeft <= 60 && minsLeft > 15) {
        reminderSpec = {
          colIndex: 8,
          label: 'Sent60',
          subject: 'Reminder: Your interview starts in 1 hour — First Noble Step',
          eyebrow: 'Interview reminder · 1 hour left.',
          headlineHtml: 'Starting in<br>one hour.',
          intro: 'This is a reminder that your interview with First Noble Step starts in 1 hour. Please make sure your camera, microphone, and internet connection are ready.',
          detailMode: 'time_only',
          rescheduleUrl: buildRescheduleUrl(ref, token),
        };
      } else if (!sent15 && minsLeft <= 15 && minsLeft > 0) {
        reminderSpec = {
          colIndex: 9,
          label: 'Sent15',
          subject: 'Reminder: Your interview starts in 15 minutes — First Noble Step',
          eyebrow: 'Interview reminder · 15 minutes left.',
          headlineHtml: 'Almost time<br>to join.',
          intro: 'Your interview with First Noble Step starts in 15 minutes. Please get ready and join on time using the button below.',
          detailMode: 'link_only',
          rescheduleUrl: buildRescheduleUrl(ref, token),
        };
      } else if (!sent0 && minsLeft <= 0 && minsLeft > -30) {
        reminderSpec = {
          colIndex: 10,
          label: 'Sent0',
          subject: 'Your interview is starting now — First Noble Step',
          eyebrow: 'Your interview is starting now.',
          headlineHtml: 'We are ready<br>for you.',
          intro: 'Your interview with First Noble Step is starting now. Please join the meeting right away using the button below.',
          detailMode: 'link_only',
          rescheduleUrl: '',
        };
      }

      if (!reminderSpec) continue;

      const result = withRetry(function () {
        sendInterviewEmail({
          email: email,
          name: name,
          dateLabel: cleanDateLabel,
          timeStr: cleanTimeStr,
          meetLink: meetLink,
          ref: ref,
          subject: reminderSpec.subject,
          eyebrow: reminderSpec.eyebrow,
          headlineHtml: reminderSpec.headlineHtml,
          intro: reminderSpec.intro,
          detailMode: reminderSpec.detailMode,
          rescheduleUrl: reminderSpec.rescheduleUrl,
        });
      }, CONFIG.MAX_RETRIES);

      if (result.ok) {
        // Persist immediately per row for idempotency
        rSheet.getRange(rowNum, reminderSpec.colIndex).setValue('YES');
        sentCount++;
      } else {
        errorCount++;
        const msg = reminderSpec.label + ': ' + result.error;
        errorMessages.push((ref || 'Row ' + rowNum) + ' (' + msg + ')');
        logRun('sendScheduledReminders', ref || ('Row ' + rowNum), 'ROW_ERROR', result.attempts, msg, Date.now() - rowStart);
      }
    }

    const summaryStatus = errorCount > 0 ? 'PARTIAL_ERROR' : 'OK';
    logRun(
      'sendScheduledReminders',
      'SUMMARY',
      summaryStatus,
      sentCount,
      errorCount > 0 ? errorMessages.join(' | ').slice(0, 500) : 'Sent ' + sentCount + ' reminder(s)',
      Date.now() - runStart
    );

    if (errorCount >= CONFIG.ERROR_ALERT_THRESHOLD) {
      sendAdminAlertWithCooldown(
        'Interview Reminder Batch Errors (' + errorCount + ')',
        'sendScheduledReminders encountered ' + errorCount + ' error(s) (sent ' + sentCount + ').\n\nDetails:\n- ' + errorMessages.join('\n- ')
      );
    }
  } catch (fatalErr) {
    logRun('sendScheduledReminders', 'FATAL', 'FATAL_ERROR', 1, String(fatalErr), Date.now() - runStart);
    sendAdminAlertWithCooldown(
      'FATAL: sendScheduledReminders crashed',
      'sendScheduledReminders failed completely:\n\n' + String(fatalErr) + '\n\nStack:\n' + (fatalErr && fatalErr.stack ? fatalErr.stack : 'N/A')
    );
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * SELF-SERVE CANDIDATE RESCHEDULE FLOW
 * ========================================================================== */

function renderReschedulePage(ref, token) {
  const tpl = HtmlService.createTemplateFromFile('Reschedule');
  tpl.logoUrl = CONFIG.LOGO_URL;
  tpl.companyName = CONFIG.COMPANY_NAME;
  tpl.supportEmail = CONFIG.SUPPORT_EMAIL;

  const lookup = findReminderByRefAndToken(ref, token);
  if (!lookup.ok) {
    tpl.stateJson = JSON.stringify({
      ok: false,
      error: lookup.error,
      supportEmail: CONFIG.SUPPORT_EMAIL,
    });
  } else {
    const rec = lookup.record;
    const limitReached = rec.rescheduleCount >= CONFIG.MAX_RESCHEDULES;
    tpl.stateJson = JSON.stringify({
      ok: true,
      limitReached: limitReached,
      maxReschedules: CONFIG.MAX_RESCHEDULES,
      rescheduleCount: rec.rescheduleCount,
      supportEmail: CONFIG.SUPPORT_EMAIL,
      ref: rec.ref,
      token: rec.token,
      name: rec.name,
      email: rec.email,
      currentDateLabel: rec.dateLabel,
      currentTime: rec.timeStr,
      days: limitReached ? [] : buildUpcomingSlotsForReschedule(),
    });
  }

  return tpl.evaluate()
    .setTitle('Reschedule Interview — First Noble Step')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Called from Reschedule.html via google.script.run.submitReschedule(ref, token, dateIso, timeStr)
 */
function submitReschedule(ref, token, dateIso, timeStr) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    return { ok: false, error: 'System is busy. Please try again in a few seconds.' };
  }
  try {
    return processRescheduleInternal(ref, token, dateIso, timeStr);
  } finally {
    lock.releaseLock();
  }
}

function processRescheduleInternal(ref, token, dateIso, timeStr) {
  const startedAt = Date.now();
  const cleanRef = String(ref || '').trim();
  const cleanToken = String(token || '').trim();
  const cleanDate = String(dateIso || '').trim();
  const cleanTime = normalizeTimeString(String(timeStr || '').trim());

  const lookup = findReminderByRefAndToken(cleanRef, cleanToken);
  if (!lookup.ok) {
    return { ok: false, error: lookup.error };
  }

  const rec = lookup.record;
  if (rec.rescheduleCount >= CONFIG.MAX_RESCHEDULES) {
    return {
      ok: false,
      error: 'You have reached the maximum number of reschedules (' + CONFIG.MAX_RESCHEDULES + '). Please contact ' + CONFIG.SUPPORT_EMAIL + ' for assistance.',
    };
  }

  const newStart = parseSlotDateTime(cleanDate, cleanTime);
  if (!newStart) {
    return { ok: false, error: 'Invalid date or time selected.' };
  }
  if (isSlotBlockedBySchedule(cleanDate, cleanTime)) {
    return { ok: false, error: 'This time slot is not available for interviews.' };
  }

  // Prevent double-booking against both Reminders (StartISO) and Registrations
  const booked = getBookedTimesForDate(cleanDate);
  if (booked.indexOf(cleanTime) !== -1) {
    return { ok: false, error: 'That slot was just booked by another candidate. Please select a different time.' };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rSheet = ensureRemindersSchema(ss);
  const newShortDate = formatShortDate(newStart, cleanDate);
  const newCount = rec.rescheduleCount + 1;

  // Create updated Google Calendar event with Meet (fallback to existing link if Calendar fails)
  let newMeetLink = rec.meetLink;
  try {
    const createdLink = createCalendarEventWithMeet(rec.name, rec.email, '', rec.ref, newStart);
    if (createdLink) newMeetLink = createdLink;
  } catch (calErr) {
    logRun('processRescheduleInternal', rec.ref, 'CALENDAR_WARN', 1, String(calErr), Date.now() - startedAt);
  }

  // Atomically update Reminders row (force Time as plain text with leading apostrophe to prevent 1899 Date)
  rSheet.getRange(rec.rowNum, 4, 1, 9).setValues([[
    newStart.toISOString(),
    safeCell(newShortDate),
    "'" + cleanTime,
    safeCell(newMeetLink),
    '', // Reset Sent60
    '', // Reset Sent15
    '', // Reset Sent0
    rec.token,
    newCount,
  ]]);

  // Update Status in Registrations
  updateRegistrationStatus(ss, rec.ref, 'Interview: ' + cleanDate + ' ' + cleanTime);

  // Send confirmation email to candidate
  sendInterviewEmail({
    email: rec.email,
    name: rec.name,
    dateLabel: newShortDate,
    timeStr: cleanTime,
    meetLink: newMeetLink,
    ref: rec.ref,
    subject: 'Interview rescheduled — ' + newShortDate + ' · ' + cleanTime + ' | First Noble Step',
    eyebrow: 'Your interview has been rescheduled.',
    headlineHtml: 'New interview<br>time confirmed.',
    intro: 'Your interview with First Noble Step has been successfully rescheduled. Here are your updated interview details.',
    detailMode: 'full',
    rescheduleUrl: newCount < CONFIG.MAX_RESCHEDULES ? buildRescheduleUrl(rec.ref, rec.token) : '',
  });

  // Notify admin briefly
  try {
    MailApp.sendEmail({
      to: CONFIG.ALERT_EMAIL,
      subject: 'Interview Rescheduled: ' + rec.name + ' (' + rec.ref + ')',
      body:
        'Candidate: ' + rec.name + ' (' + rec.email + ')\n' +
        'Reference: ' + rec.ref + '\n' +
        'Previous Slot: ' + rec.dateLabel + ' · ' + rec.timeStr + '\n' +
        'New Slot: ' + newShortDate + ' · ' + cleanTime + ' (' + cleanDate + ')\n' +
        'Reschedule Count: ' + newCount + ' / ' + CONFIG.MAX_RESCHEDULES + '\n' +
        'Meet Link: ' + (newMeetLink || 'N/A'),
    });
  } catch (notifyErr) {
    logRun('processRescheduleInternal', rec.ref, 'ADMIN_NOTIFY_WARN', 1, String(notifyErr), 0);
  }

  logRun('processRescheduleInternal', rec.ref, 'RESCHEDULED', newCount, rec.dateLabel + ' ' + rec.timeStr + ' -> ' + newShortDate + ' ' + cleanTime, Date.now() - startedAt);

  return {
    ok: true,
    newDateLabel: newShortDate,
    newTime: cleanTime,
    rescheduleCount: newCount,
    maxReschedules: CONFIG.MAX_RESCHEDULES,
  };
}

function findReminderByRefAndToken(ref, token) {
  if (!ref || !token) {
    return { ok: false, error: 'This reschedule link is missing required verification details.' };
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rSheet = ensureRemindersSchema(ss);
  const lastRow = rSheet.getLastRow();
  if (lastRow < 2) {
    return { ok: false, error: 'Interview record not found.' };
  }

  const numRows = lastRow - 1;
  const rawValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getValues();
  const displayValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getDisplayValues();

  // Search from bottom to top so the most recent booking for a reference wins
  for (let i = numRows - 1; i >= 0; i--) {
    const rowRef = String(displayValues[i][0] || '').trim();
    const rowToken = String(displayValues[i][10] || '').trim();
    if (rowRef === ref && rowToken && rowToken === token) {
      const startIso = String(displayValues[i][3] || rawValues[i][3] || '').trim();
      const startDate = new Date(startIso);
      return {
        ok: true,
        record: {
          rowNum: i + 2,
          ref: rowRef,
          name: String(displayValues[i][1] || '').trim(),
          email: String(displayValues[i][2] || '').trim(),
          startIso: startIso,
          dateLabel: formatShortDate(startDate, displayValues[i][4]),
          timeStr: formatTimePKT(rawValues[i][5], displayValues[i][5], startDate),
          meetLink: String(displayValues[i][6] || '').trim(),
          token: rowToken,
          rescheduleCount: parseInt(displayValues[i][11], 10) || 0,
        },
      };
    }
  }
  return { ok: false, error: 'Invalid or expired reschedule link. Please contact ' + CONFIG.SUPPORT_EMAIL + '.' };
}

function buildUpcomingSlotsForReschedule() {
  const days = [];
  // Anchor to noon PKT today, then step +1 day at a time so there is zero UTC midnight drift
  const todayPktIso = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
  let cursorMs = new Date(todayPktIso + 'T12:00:00+05:00').getTime() + 24 * 60 * 60 * 1000;

  while (days.length < CONFIG.UPCOMING_DAYS_COUNT) {
    const cursor = new Date(cursorMs);
    const dow = getPktDayOfWeek(cursor); // 0=Sun, 1=Mon ... 6=Sat strictly in Asia/Karachi
    if (CONFIG.ALLOWED_DAYS.indexOf(dow) !== -1) {
      const iso = Utilities.formatDate(cursor, CONFIG.TIMEZONE, 'yyyy-MM-dd');
      const isSaturday = dow === 6;
      const baseSlots = isSaturday ? CONFIG.SATURDAY_SLOTS : CONFIG.WEEKDAY_SLOTS;
      const booked = getBookedTimesForDate(iso);

      const slots = baseSlots.map(function (slot) {
        const isJummahOff = isJummahBlackout(iso, slot);
        const isBooked = !isJummahOff && booked.indexOf(slot) !== -1;
        return {
          time: slot,
          available: !isJummahOff && !isBooked,
          label: isJummahOff ? 'Jummah Off' : (isBooked ? 'Booked' : ''),
        };
      });

      days.push({
        iso: iso,
        dayName: Utilities.formatDate(cursor, CONFIG.TIMEZONE, 'EEE').toUpperCase(),
        dayNum: Utilities.formatDate(cursor, CONFIG.TIMEZONE, 'd'),
        monthName: Utilities.formatDate(cursor, CONFIG.TIMEZONE, 'MMM'),
        fullLabel: Utilities.formatDate(cursor, CONFIG.TIMEZONE, 'EEEE, MMMM d, yyyy'),
        slots: slots,
      });
    }
    cursorMs += 24 * 60 * 60 * 1000;
  }
  return days;
}

function getPktDayOfWeek(dateObj) {
  // 'u' returns ISO day of week in Asia/Karachi: '1'=Mon ... '6'=Sat, '7'=Sun
  const isoDow = parseInt(Utilities.formatDate(dateObj, CONFIG.TIMEZONE, 'u'), 10);
  return isoDow === 7 ? 0 : isoDow;
}

function getPktMinutesOfDay(dateObj) {
  const h = parseInt(Utilities.formatDate(dateObj, CONFIG.TIMEZONE, 'H'), 10);
  const m = parseInt(Utilities.formatDate(dateObj, CONFIG.TIMEZONE, 'm'), 10);
  return h * 60 + m;
}

function isJummahBlackout(dateIso, timeStr) {
  const start = parseSlotDateTime(dateIso, timeStr);
  if (!start) return false;
  const dow = getPktDayOfWeek(start);
  if (dow !== CONFIG.JUMMAH_BLACKOUT.DAY) return false;
  if (CONFIG.JUMMAH_BLACKOUT.START_ISO && dateIso < CONFIG.JUMMAH_BLACKOUT.START_ISO) return false;
  const mins = getPktMinutesOfDay(start);
  return mins >= CONFIG.JUMMAH_BLACKOUT.START_MIN && mins < CONFIG.JUMMAH_BLACKOUT.END_MIN;
}

function isSlotBlockedBySchedule(dateIso, timeStr) {
  const start = parseSlotDateTime(dateIso, timeStr);
  if (!start) return true;
  const dow = getPktDayOfWeek(start);
  if (CONFIG.ALLOWED_DAYS.indexOf(dow) === -1) return true; // Sunday (0) strictly blocked
  const allowed = dow === 6 ? CONFIG.SATURDAY_SLOTS : CONFIG.WEEKDAY_SLOTS;
  if (allowed.indexOf(timeStr) === -1) return true;
  if (isJummahBlackout(dateIso, timeStr)) return true; // Friday 13:00–14:30 PKT blocked
  return false;
}

/**
 * Safe helper to find any upcoming Sunday interviews in Reminders.
 * Run with no arguments (default sendEmails = false) for a read-only dry run.
 * Call findSundayInterviews(true) only when you are ready to email those candidates a one-click reschedule link.
 */
function findSundayInterviews(sendEmails) {
  const shouldSend = sendEmails === true;
  const startedAt = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rSheet = ensureRemindersSchema(ss);
  const lastRow = rSheet.getLastRow();
  if (lastRow < 2) {
    Logger.log('No rows in Reminders.');
    return [];
  }

  const numRows = lastRow - 1;
  const rawValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getValues();
  const displayValues = rSheet.getRange(2, 1, numRows, REMINDERS_HEADERS.length).getDisplayValues();
  const now = Date.now();
  const matches = [];

  for (let i = 0; i < numRows; i++) {
    const rowNum = i + 2;
    const ref = String(displayValues[i][0] || '').trim();
    const name = String(displayValues[i][1] || '').trim();
    const email = String(displayValues[i][2] || '').trim();
    const startIso = String(displayValues[i][3] || rawValues[i][3] || '').trim();
    const meetLink = String(displayValues[i][6] || '').trim();
    let token = String(displayValues[i][10] || '').trim();

    if (!startIso) continue;
    const startDate = new Date(startIso);
    if (isNaN(startDate.getTime()) || startDate.getTime() < now) continue;

    if (getPktDayOfWeek(startDate) === 0) {
      const cleanDate = formatShortDate(startDate, displayValues[i][4]);
      const cleanTime = formatTimePKT(rawValues[i][5], displayValues[i][5], startDate);

      if (shouldSend && !token) {
        token = Utilities.getUuid();
        rSheet.getRange(rowNum, 11).setValue(token);
      }

      const rescheduleUrl = token ? buildRescheduleUrl(ref, token) : '';
      let emailSent = false;

      if (shouldSend && email && rescheduleUrl) {
        sendInterviewEmail({
          email: email,
          name: name,
          dateLabel: cleanDate,
          timeStr: cleanTime,
          meetLink: '',
          ref: ref,
          subject: 'Action required: Please reschedule your interview — First Noble Step',
          eyebrow: 'Interview schedule update.',
          headlineHtml: 'Please choose a<br>new interview day.',
          intro: 'We conduct interviews Monday to Saturday only, and your current slot was accidentally scheduled on a Sunday. Please use the button below to pick a convenient Monday–Saturday time slot.',
          detailMode: 'full',
          rescheduleUrl: rescheduleUrl,
        });
        emailSent = true;
      }

      matches.push({
        rowNum: rowNum,
        ref: ref,
        name: name,
        email: email,
        dateLabel: cleanDate,
        timeStr: cleanTime,
        emailSent: emailSent,
      });
    }
  }

  Logger.log('findSundayInterviews(sendEmails=' + shouldSend + ') found ' + matches.length + ' upcoming Sunday interview(s): ' + JSON.stringify(matches));
  logRun(
    'findSundayInterviews',
    shouldSend ? 'SEND_MODE' : 'DRY_RUN',
    'OK',
    matches.length,
    matches.map(function (m) { return m.ref + ' (' + m.dateLabel + ' ' + m.timeStr + ')'; }).join(', ').slice(0, 500),
    Date.now() - startedAt
  );
  return matches;
}

/* ============================================================================
 * AVAILABILITY, SCHEMA, RETRY & LOGGING HELPERS
 * ========================================================================== */

function getBookedTimesForDate(dateStr) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const booked = {};

  // 1. Check Registrations Status column
  const regSheet = ss.getSheetByName(CONFIG.SHEETS.REGISTRATIONS) || ss.getSheets()[0];
  const regLastRow = regSheet.getLastRow();
  const prefix = 'Interview: ' + dateStr + ' ';
  if (regLastRow > 1) {
    const statuses = regSheet.getRange(2, 3, regLastRow - 1, 1).getDisplayValues();
    for (let i = 0; i < statuses.length; i++) {
      const s = String(statuses[i][0] || '').trim();
      if (s.indexOf(prefix) === 0) {
        const t = normalizeTimeString(s.slice(prefix.length).trim());
        if (t) booked[t] = true;
      }
    }
  }

  // 2. Check Reminders StartISO column (prevents double-booking even if Status was edited)
  const rSheet = ss.getSheetByName(CONFIG.SHEETS.REMINDERS);
  if (rSheet && rSheet.getLastRow() > 1) {
    const startIsos = rSheet.getRange(2, 4, rSheet.getLastRow() - 1, 1).getDisplayValues();
    for (let i = 0; i < startIsos.length; i++) {
      const iso = String(startIsos[i][0] || '').trim();
      if (!iso) continue;
      const d = new Date(iso);
      if (isNaN(d.getTime())) continue;
      if (Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd') === dateStr) {
        booked[Utilities.formatDate(d, CONFIG.TIMEZONE, 'h:mm a')] = true;
      }
    }
  }

  return Object.keys(booked);
}

function queueReminders(ss, reference, name, email, start, shortDate, timeStr, meetLink, token) {
  const rSheet = ensureRemindersSchema(ss);
  rSheet.appendRow([
    safeCell(reference),
    safeCell(name),
    safeCell(email),
    start.toISOString(),
    safeCell(shortDate),
    "'" + normalizeTimeString(timeStr), // Force plain text so Sheets never turns it into 1899 Date
    safeCell(meetLink),
    '',
    '',
    '',
    token || Utilities.getUuid(),
    0,
  ]);
}

function ensureRemindersSchema(ss) {
  let rSheet = ss.getSheetByName(CONFIG.SHEETS.REMINDERS);
  if (!rSheet) {
    rSheet = ss.insertSheet(CONFIG.SHEETS.REMINDERS);
    rSheet.appendRow(REMINDERS_HEADERS);
    return rSheet;
  }
  const lastCol = rSheet.getLastColumn();
  if (lastCol < REMINDERS_HEADERS.length) {
    const existing = lastCol > 0 ? rSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];
    for (let c = existing.length; c < REMINDERS_HEADERS.length; c++) {
      rSheet.getRange(1, c + 1).setValue(REMINDERS_HEADERS[c]);
    }
  }
  return rSheet;
}

function updateRegistrationStatus(ss, reference, newStatus) {
  if (!reference) return;
  const sheet = ss.getSheetByName(CONFIG.SHEETS.REGISTRATIONS) || ss.getSheets()[0];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const refs = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  for (let i = 0; i < refs.length; i++) {
    if (String(refs[i][0]).trim() === String(reference).trim()) {
      sheet.getRange(i + 2, 3).setValue(newStatus);
      return;
    }
  }
}

function withRetry(fn, maxAttempts) {
  let lastErr = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fn();
      return { ok: true, attempts: attempt, error: '' };
    } catch (err) {
      lastErr = String(err);
      if (attempt < maxAttempts) {
        Utilities.sleep(CONFIG.RETRY_BASE_MS * Math.pow(2, attempt - 1));
      }
    }
  }
  return { ok: false, attempts: maxAttempts, error: lastErr };
}

function logRun(fnName, ref, status, attempts, errorMsg, durationMs) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let logSheet = ss.getSheetByName(CONFIG.SHEETS.RUN_LOGS);
    if (!logSheet) {
      logSheet = ss.insertSheet(CONFIG.SHEETS.RUN_LOGS);
      logSheet.appendRow(RUN_LOGS_HEADERS);
    }
    const ts = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    logSheet.appendRow([
      ts,
      fnName,
      safeCell(ref),
      status,
      attempts,
      safeCell(String(errorMsg || '').slice(0, 500)),
      durationMs,
    ]);
  } catch (e) {
    Logger.log('logRun failed: ' + e);
  }
}

function sendAdminAlertWithCooldown(subject, body) {
  try {
    const props = PropertiesService.getScriptProperties();
    const lastAlert = Number(props.getProperty('LAST_ALERT_MS') || '0');
    const now = Date.now();
    if (now - lastAlert < CONFIG.ALERT_COOLDOWN_MINUTES * 60 * 1000) {
      return;
    }
    MailApp.sendEmail({
      to: CONFIG.ALERT_EMAIL,
      subject: '[FNS Automation Alert] ' + subject,
      body: body + '\n\nTime (PKT): ' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss'),
    });
    props.setProperty('LAST_ALERT_MS', String(now));
  } catch (e) {
    Logger.log('sendAdminAlertWithCooldown failed: ' + e);
  }
}

/* ============================================================================
 * EMAIL, CALENDAR & DATE/TIME FORMATTING HELPERS
 * ========================================================================== */

function buildRescheduleUrl(ref, token) {
  if (!ref || !token) return '';
  const base = (CONFIG.WEB_APP_URL || ScriptApp.getService().getUrl() || '').trim();
  if (!base) return '';
  const sep = base.indexOf('?') === -1 ? '?' : '&';
  return base + sep + 'ref=' + encodeURIComponent(ref) + '&token=' + encodeURIComponent(token);
}

function formatShortDate(start, fallback) {
  if (start && !isNaN(start.getTime())) {
    return Utilities.formatDate(start, CONFIG.TIMEZONE, 'EEE, d MMM');
  }
  return String(fallback || '');
}

/**
 * Eliminates the 1899 Google Sheets time-only Date bug by always returning clean 12-hour PKT text (e.g. "12:00 PM").
 */
function formatTimePKT(rawVal, displayVal, startDate) {
  if (startDate && !isNaN(startDate.getTime())) {
    return Utilities.formatDate(startDate, CONFIG.TIMEZONE, 'h:mm a');
  }
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    return Utilities.formatDate(rawVal, CONFIG.TIMEZONE, 'h:mm a');
  }
  return normalizeTimeString(String(displayVal || rawVal || '').trim());
}

function normalizeTimeString(s) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i.exec(String(s || '').trim());
  if (!m) return String(s || '').trim();
  return parseInt(m[1], 10) + ':' + m[2] + ' ' + m[3].toUpperCase();
}

function sendInterviewEmail(opts) {
  const mode = opts.detailMode || 'full';
  const safeName = escapeHtml(opts.name);
  const safeDate = escapeHtml(opts.dateLabel);
  const safeTime = escapeHtml(opts.timeStr);
  const safeMeet = escapeHtml(opts.meetLink || '');
  const safeReschedule = escapeHtml(opts.rescheduleUrl || '');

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

  const buttonsHtml =
    (safeMeet || safeReschedule
      ? '<div style="margin-top:28px;">' +
          (safeMeet
            ? '<a href="' + safeMeet + '" style="display:inline-block;background:#086b35;color:#ffffff;text-decoration:none;font-size:17px;font-weight:600;padding:15px 28px;border-radius:999px;margin-right:12px;margin-bottom:10px;">Online Meeting Link</a>'
            : '') +
          (safeReschedule
            ? '<a href="' + safeReschedule + '" style="display:inline-block;background:#ffffff;color:#086b35;border:1.5px solid #086b35;text-decoration:none;font-size:16px;font-weight:600;padding:13px 24px;border-radius:999px;margin-bottom:10px;">Reschedule Interview</a>'
            : '') +
        '</div>'
      : '');

  const htmlBody =
    '<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Arial,sans-serif;">' +
    '<div style="max-width:640px;margin:0 auto;padding:32px 24px 56px;">' +
      '<p style="margin:0;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;">' + escapeHtml(opts.eyebrow) + '</p>' +
      '<div style="margin-top:24px;"><img src="' + CONFIG.LOGO_URL + '" alt="First Noble Step" width="44" style="display:block;width:44px;height:auto;border:0;"></div>' +
      '<h1 style="margin:20px 0 0;font-size:38px;line-height:1.08;font-weight:700;letter-spacing:-0.035em;color:#1d1d1f;">' + opts.headlineHtml + '</h1>' +
      '<div style="margin-top:24px;color:#777b80;font-size:17px;line-height:1.55;">' +
        '<p style="margin:0 0 14px;">Hello ' + safeName + ',</p>' +
        '<p style="margin:0;">' + escapeHtml(opts.intro) + '</p>' +
      '</div>' +
      detailsHtml +
      buttonsHtml +
      '<div style="margin-top:56px;padding-top:20px;border-top:1px solid #e8ece9;color:#8a8f8b;font-size:13px;line-height:1.6;">' +
        '<p style="margin:0;">' + CONFIG.COMPANY_NAME + '</p>' +
        '<p style="margin:4px 0 0;">129 CCA-3, Block-X, DHA Phase 7, Lahore, Pakistan</p>' +
        '<p style="margin:4px 0 0;">' + CONFIG.SUPPORT_EMAIL + ' &middot; firstnoblestep.com</p>' +
      '</div>' +
      '<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#ffffff;">' + escapeHtml(opts.ref || '') + ' ' + Date.now() + '</div>' +
    '</div></body></html>';

  const plainDetails =
    mode === 'full'
      ? 'Date: ' + opts.dateLabel + '\nTime: ' + opts.timeStr + '\n'
      : mode === 'time_only'
        ? 'Time: ' + opts.timeStr + '\n'
        : '';

  MailApp.sendEmail({
    to: String(opts.email).trim(),
    subject: opts.subject,
    body:
      'Hello ' + opts.name + ',\n\n' +
      opts.intro + '\n\n' +
      plainDetails +
      (opts.meetLink ? 'Online Meeting Link: ' + opts.meetLink + '\n' : '') +
      (opts.rescheduleUrl ? 'Reschedule Interview: ' + opts.rescheduleUrl + '\n' : '') + '\n' +
      CONFIG.COMPANY_NAME,
    htmlBody: htmlBody,
  });
}

function createCalendarEventWithMeet(name, email, phone, reference, start) {
  if (!start) return '';
  const end = new Date(start.getTime() + CONFIG.SLOT_DURATION_MINUTES * 60 * 1000);
  const desc =
    'Student: ' + name +
    '\nEmail: ' + email +
    '\nPhone: ' + phone +
    '\nRef: ' + reference;

  const ev = Calendar.Events.insert(
    {
      summary: 'Interview — ' + name + ' (FIRST NOBLE STEP)',
      description: desc,
      start: { dateTime: Utilities.formatDate(start, CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"), timeZone: CONFIG.TIMEZONE },
      end: { dateTime: Utilities.formatDate(end, CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"), timeZone: CONFIG.TIMEZONE },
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
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  const t = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(timeStr || '').trim());
  if (!m || !t) return null;
  let hour = parseInt(t[1], 10);
  const min = parseInt(t[2], 10);
  const ampm = t[3].toUpperCase();
  if (ampm === 'PM' && hour !== 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;
  const hh = hour < 10 ? '0' + hour : String(hour);
  const mm = min < 10 ? '0' + min : String(min);
  // Always parse strictly in Asia/Karachi (+05:00) — never server/UTC timezone
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + hh + ':' + mm + ':00+05:00');
  return isNaN(d.getTime()) ? null : d;
}

function safeCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
