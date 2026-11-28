import { useEffect, useRef } from 'react'
import type { Inquiry } from '../lib/inquiries'

export function InterviewView({ inquiry }: { inquiry: Inquiry }) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  return (
    <section className="interview-view" id="interview-view" aria-labelledby="interview-title">
      <h2 id="interview-title" ref={headingRef} tabIndex={-1} className="sr-only">
        Book Your Interview, {inquiry.name.split(/\s+/)[0]}
      </h2>
      <div className="interview-frame-wrap">
        <iframe
          src="https://interview-booking-fns.vercel.app/"
          title="Book Your Interview — FIRST NOBLE STEP"
          className="interview-frame"
          loading="eager"
        />
      </div>
    </section>
  )
}
