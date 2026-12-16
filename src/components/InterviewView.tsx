import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertOctagon, CheckCircle2, ChevronRight, Mail, Menu } from 'lucide-react'
import type { Inquiry } from '../lib/inquiries'

const WEBHOOK_URL = (import.meta.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL ?? '').trim()

const TIME_SLOTS = [
  '12:00 PM', '12:20 PM', '12:40 PM',
  '1:00 PM', '1:20 PM', '1:40 PM',
  '2:00 PM', '2:20 PM', '2:40 PM',
  '3:00 PM', '3:20 PM', '3:40 PM',
  '4:00 PM', '4:20 PM', '4:40 PM',
]

const SATURDAY_SLOTS = [
  '12:00 PM', '12:20 PM', '12:40 PM',
  '1:00 PM', '1:20 PM', '1:40 PM',
  '2:00 PM', '2:20 PM', '2:40 PM',
  '3:00 PM', '3:20 PM', '3:40 PM',
  '4:00 PM',
]

// Starting from next week (Mon 2026-12-21), block 1:00 PM – 2:30 PM on all Fridays for Jummah
const JUMMAH_OFF_START_ISO = '2026-12-21'
const JUMMAH_OFF_SLOTS = new Set([
  '1:00 PM', '1:20 PM', '1:40 PM', '2:00 PM', '2:20 PM',
])

type DayOption = {
  iso: string
  dayName: string
  dayNum: string
  monthName: string
  fullLabel: string
  isFriday: boolean
  isSaturday: boolean
}

function getUpcomingInterviewDays(count = 5): DayOption[] {
  const days: DayOption[] = []
  const cursor = new Date()
  cursor.setDate(cursor.getDate() + 1)
  while (days.length < count) {
    const dow = cursor.getDay()
    if (dow !== 0) {
      days.push({
        iso: cursor.toISOString().slice(0, 10),
        dayName: cursor.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
        dayNum: String(cursor.getDate()),
        monthName: cursor.toLocaleDateString('en-US', { month: 'short' }),
        fullLabel: cursor.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
        isFriday: dow === 5,
        isSaturday: dow === 6,
      })
    }
    cursor.setDate(cursor.getDate() + 1)
  }
  return days
}

export function InterviewView({ inquiry }: { inquiry: Inquiry }) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const days = useMemo(() => getUpcomingInterviewDays(5), [])
  const [selectedDate, setSelectedDate] = useState<string>(days[0]?.iso ?? '')
  const [selectedTime, setSelectedTime] = useState<string>('')
  const [modalOpen, setModalOpen] = useState(false)
  const [slotsByDate, setSlotsByDate] = useState<Record<string, string[]>>({})
  const [loadingSlots, setLoadingSlots] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const unavailable = slotsByDate[selectedDate] ?? []

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (!selectedDate || !WEBHOOK_URL) {
      setLoadingSlots(false)
      return
    }
    let active = true
    const hasCached = selectedDate in slotsByDate
    if (!hasCached) setLoadingSlots(true)

    fetch(`${WEBHOOK_URL}?date=${encodeURIComponent(selectedDate)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!active) return
        const list = data && Array.isArray(data.unavailable) ? data.unavailable : []
        setSlotsByDate(prev => ({ ...prev, [selectedDate]: list }))
      })
      .catch(() => {
        if (!active) return
        setSlotsByDate(prev => (selectedDate in prev ? prev : { ...prev, [selectedDate]: [] }))
      })
      .finally(() => {
        if (active) setLoadingSlots(false)
      })

    return () => { active = false }
  }, [selectedDate])

  useEffect(() => {
    if (!WEBHOOK_URL) return
    const idx = days.findIndex(d => d.iso === selectedDate)
    const nextDay = idx >= 0 ? days[idx + 1] : undefined
    if (!nextDay || nextDay.iso in slotsByDate) return
    fetch(`${WEBHOOK_URL}?date=${encodeURIComponent(nextDay.iso)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!data || !Array.isArray(data.unavailable)) return
        setSlotsByDate(prev => ({ ...prev, [nextDay.iso]: data.unavailable }))
      })
      .catch(() => {})
  }, [selectedDate, days])

  async function handleConfirm() {
    if (!selectedDate || !selectedTime || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const payload = {
        action: 'book_interview',
        reference: inquiry.reference,
        name: inquiry.name,
        email: inquiry.email,
        phone: inquiry.phone,
        date: selectedDate,
        time: selectedTime,
        fullLabel: activeDay?.fullLabel ?? selectedDate,
      }
      if (!WEBHOOK_URL) {
        throw new Error('Booking webhook is not configured.')
      }
      const res = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `Booking failed (HTTP ${res.status}). Check Apps Script deployment.`)
      }
      setSlotsByDate(prev => {
        const cur = prev[selectedDate] ?? []
        return cur.includes(selectedTime) ? prev : { ...prev, [selectedDate]: [...cur, selectedTime] }
      })
      setModalOpen(false)
      setConfirmed(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not confirm your interview slot. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const activeDay = days.find(d => d.iso === selectedDate)
  const visibleSlots = activeDay?.isSaturday ? SATURDAY_SLOTS : TIME_SLOTS

  return (
    <section className="fns-interview-page" id="interview-view" aria-labelledby="interview-title">
      <header className="fns-interview-header">
        <div className="fns-interview-logo">
          <img src="/images/fieldwork-mark.png" alt="FIRST NOBLE STEP" width="44" height="44" />
        </div>
        <h1 id="interview-title" ref={headingRef} tabIndex={-1}>Book Your Interview</h1>
      </header>

      <div className="fns-interview-body">
        {confirmed ? (
          <div className="fns-interview-confirmed">
            <CheckCircle2 size={46} strokeWidth={1.6} />
            <h2>Interview Confirmed</h2>
            <p>
              <strong>{activeDay?.fullLabel ?? selectedDate}</strong> · <strong>{selectedTime}</strong>
            </p>
            <p className="fns-confirmed-sub">
              Confirmation email sent to <strong>{inquiry.email}</strong>.
            </p>
            <div className="fns-spam-guide" role="note">
              <p className="fns-spam-title">Can&apos;t find the email in your Inbox?</p>
              <p className="fns-spam-desc">Please check your <strong>Spam / Junk</strong> folder:</p>
              <div className="fns-spam-steps">
                <span className="fns-spam-pill"><Mail size={15} strokeWidth={2} /> Gmail</span>
                <ChevronRight size={15} className="fns-spam-arrow" aria-hidden="true" />
                <span className="fns-spam-pill"><Menu size={15} strokeWidth={2} /> Menu</span>
                <ChevronRight size={15} className="fns-spam-arrow" aria-hidden="true" />
                <span className="fns-spam-pill is-spam"><AlertOctagon size={15} strokeWidth={2} /> Spam</span>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="fns-days-row" role="radiogroup" aria-label="Select interview date">
              {days.map(day => (
                <button
                  key={day.iso}
                  type="button"
                  role="radio"
                  aria-checked={selectedDate === day.iso}
                  className={`fns-day-card ${selectedDate === day.iso ? 'is-active' : ''}`}
                  onClick={() => { setSelectedDate(day.iso); setSelectedTime(''); setError('') }}
                >
                  <span className="fns-day-name">{day.dayName}</span>
                  <strong className="fns-day-num">{day.dayNum}</strong>
                  <span className="fns-day-month">{day.monthName}</span>
                </button>
              ))}
            </div>

            <div className="fns-slots-grid" role="radiogroup" aria-label="Select interview time" aria-busy={loadingSlots}>
              {loadingSlots
                ? visibleSlots.map(slot => (
                    <div key={slot} className="fns-slot-skeleton" aria-hidden="true" />
                  ))
                : visibleSlots.map(slot => {
                    const isJummahOff = Boolean(
                      activeDay?.isFriday &&
                      activeDay.iso >= JUMMAH_OFF_START_ISO &&
                      JUMMAH_OFF_SLOTS.has(slot)
                    )
                    const isBooked = !isJummahOff && unavailable.includes(slot)
                    const isDisabled = isJummahOff || isBooked
                    return (
                      <button
                        key={slot}
                        type="button"
                        role="radio"
                        aria-checked={selectedTime === slot}
                        disabled={isDisabled}
                        className={`fns-slot-btn ${selectedTime === slot ? 'is-active' : ''} ${isDisabled ? 'is-booked' : ''} ${isJummahOff ? 'is-jummah-off' : ''}`}
                        onClick={() => { setSelectedTime(slot); setError(''); setModalOpen(true) }}
                      >
                        <span>{slot}</span>
                        {isJummahOff && <small>Jummah Off</small>}
                        {isBooked && <small>Booked</small>}
                      </button>
                    )
                  })}
            </div>
          </>
        )}
      </div>

      {modalOpen && (
        <div className="fns-modal-backdrop" role="presentation" onClick={() => !submitting && setModalOpen(false)}>
          <div className="fns-modal" role="dialog" aria-modal="true" aria-labelledby="fns-modal-title" onClick={e => e.stopPropagation()}>
            <h2 id="fns-modal-title">Schedule your interview</h2>
            <p className="fns-modal-when">{activeDay?.fullLabel ?? selectedDate} · {selectedTime}</p>
            {error && <div className="fns-modal-error" role="alert">{error}</div>}
            <div className="fns-modal-actions">
              <button type="button" className="fns-btn-cancel" disabled={submitting} onClick={() => setModalOpen(false)}>
                Cancel
              </button>
              <button type="button" className="fns-btn-confirm" disabled={submitting} onClick={handleConfirm}>
                {submitting ? 'Sending…' : 'Send confirmation email'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
