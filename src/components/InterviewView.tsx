import { useEffect, useMemo, useRef, useState } from 'react'
import { Calendar, CheckCircle2, Clock } from 'lucide-react'
import type { Inquiry } from '../lib/inquiries'

const TIME_SLOTS = [
  '12:00 PM', '12:20 PM', '12:40 PM',
  '1:00 PM', '1:20 PM', '1:40 PM',
  '2:00 PM', '2:20 PM', '2:40 PM',
  '3:00 PM', '3:20 PM', '3:40 PM',
  '4:00 PM', '4:20 PM', '4:40 PM',
]

type DayOption = {
  iso: string
  dayName: string
  dayNum: string
  monthName: string
}

function getUpcomingWeekdays(count = 5): DayOption[] {
  const days: DayOption[] = []
  const cursor = new Date()
  cursor.setDate(cursor.getDate() + 1)
  while (days.length < count) {
    const dow = cursor.getDay()
    if (dow !== 0 && dow !== 6) {
      days.push({
        iso: cursor.toISOString().slice(0, 10),
        dayName: cursor.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
        dayNum: String(cursor.getDate()),
        monthName: cursor.toLocaleDateString('en-US', { month: 'short' }),
      })
    }
    cursor.setDate(cursor.getDate() + 1)
  }
  return days
}

export function InterviewView({ inquiry }: { inquiry: Inquiry }) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const days = useMemo(() => getUpcomingWeekdays(5), [])
  const [selectedDate, setSelectedDate] = useState<string>(days[0]?.iso ?? '')
  const [selectedTime, setSelectedTime] = useState<string>('')
  const [bookedSlots, setBookedSlots] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (!selectedDate) return
    let active = true
    fetch(`/api/availability?date=${encodeURIComponent(selectedDate)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!active || !data) return
        if (Array.isArray(data.booked)) setBookedSlots(data.booked)
        else if (Array.isArray(data.bookedSlots)) setBookedSlots(data.bookedSlots)
        else setBookedSlots([])
      })
      .catch(() => {
        if (active) setBookedSlots([])
      })
    return () => { active = false }
  }, [selectedDate])

  async function handleConfirm() {
    if (!selectedDate || !selectedTime || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch('/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: inquiry.name,
          email: inquiry.email,
          phone: inquiry.phone,
          date: selectedDate,
          time: selectedTime,
        }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.error || body?.message || `Could not confirm your interview slot (${response.status}).`)
      }
      setConfirmed(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not confirm your interview slot. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const activeDay = days.find(d => d.iso === selectedDate)

  if (confirmed) {
    return (
      <section className="form-card interview-card" id="interview-view" aria-labelledby="interview-title">
        <div className="interview-confirmed">
          <CheckCircle2 size={44} strokeWidth={1.6} className="confirmed-icon" />
          <h2 id="interview-title" ref={headingRef} tabIndex={-1}>Interview Confirmed</h2>
          <p>
            Thank you, <strong>{inquiry.name}</strong>. Your interview is scheduled for{' '}
            <strong>{activeDay ? `${activeDay.dayName}, ${activeDay.dayNum} ${activeDay.monthName}` : selectedDate}</strong> at{' '}
            <strong>{selectedTime}</strong>.
          </p>
          <p className="confirmed-email">Confirmation details have been sent to <strong>{inquiry.email}</strong>.</p>
        </div>
      </section>
    )
  }

  return (
    <section className="form-card interview-card" id="interview-view" aria-labelledby="interview-title">
      <div className="form-heading">
        <div className="form-title-row">
          <h2 id="interview-title" ref={headingRef} tabIndex={-1}>Book Your Interview</h2>
        </div>
        <p>Select a date and interview time below, then click Send Confirmation.</p>
      </div>

      <div className="interview-section">
        <div className="interview-label"><Calendar size={15} /> Select Date</div>
        <div className="interview-days" role="radiogroup" aria-label="Interview date">
          {days.map(day => (
            <button
              key={day.iso}
              type="button"
              role="radio"
              aria-checked={selectedDate === day.iso}
              className={`day-chip ${selectedDate === day.iso ? 'is-selected' : ''}`}
              onClick={() => { setSelectedDate(day.iso); setSelectedTime(''); setError('') }}
            >
              <span className="day-name">{day.dayName}</span>
              <strong className="day-num">{day.dayNum}</strong>
              <span className="day-month">{day.monthName}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="interview-section">
        <div className="interview-label"><Clock size={15} /> Select Interview Time</div>
        <div className="interview-slots" role="radiogroup" aria-label="Interview time">
          {TIME_SLOTS.map(slot => {
            const isBooked = bookedSlots.includes(slot)
            return (
              <button
                key={slot}
                type="button"
                role="radio"
                aria-checked={selectedTime === slot}
                disabled={isBooked}
                className={`slot-chip ${selectedTime === slot ? 'is-selected' : ''}`}
                onClick={() => { setSelectedTime(slot); setError('') }}
              >
                {slot}
              </button>
            )
          })}
        </div>
      </div>

      {error && <div className="storage-error" role="alert">{error}</div>}

      <button
        type="button"
        className="primary-button submit-button"
        disabled={!selectedTime || submitting}
        onClick={handleConfirm}
      >
        {submitting ? 'Sending confirmation…' : 'Send Confirmation'}
      </button>
    </section>
  )
}
