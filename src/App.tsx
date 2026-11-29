import { useState } from 'react'
import { InterviewView } from './components/InterviewView'
import { InquiryForm } from './components/InquiryForm'
import type { Inquiry } from './lib/inquiries'
import './App.css'

function App() {
  const [activeInquiry, setActiveInquiry] = useState<Inquiry | null>(null)

  return (
    <div className="app-shell">
      <a className="skip-link no-print" href={activeInquiry ? '#interview-view' : '#inquiry-form'}>Skip to {activeInquiry ? 'interview booking' : 'registration form'}</a>
      <header className="site-header no-print">
        <div className="page-width header-inner">
          <div className="wordmark" aria-label="FIRST NOBLE STEP">
            <img src="/images/fieldwork-mark.png" alt="FIRST NOBLE STEP" width="32" height="44" />
          </div>
        </div>
      </header>

      <main className="page-width main-content">
        {activeInquiry ? (
          <InterviewView inquiry={activeInquiry} />
        ) : (
          <div className="contact-layout">
            <div className="form-banner">
              <img
                src="/images/registration-poster.jpeg"
                alt="Introducing Corporate E-Training Program — First Noble Step"
                width="1600"
                height="400"
                fetchPriority="high"
              />
            </div>
            <InquiryForm
              onSaved={() => {}}
              onGenerated={inquiry => setActiveInquiry(inquiry)}
            />
          </div>
        )}
      </main>

      <footer className="site-footer page-width no-print">
        <span className="copyright">© {new Date().getFullYear()} FIRST NOBLE STEP</span>
        <div className="footer-signature" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></div>
      </footer>

      <a
        href="https://www.instagram.com/firstnoblestep/"
        target="_blank"
        rel="noopener noreferrer"
        className="instagram-float no-print"
        aria-label="Follow First Noble Step on Instagram"
        title="Follow @firstnoblestep on Instagram"
      >
        <img src="/images/instagram-icon.jpeg" alt="Instagram" width="54" height="54" />
      </a>
    </div>
  )
}

export default App
