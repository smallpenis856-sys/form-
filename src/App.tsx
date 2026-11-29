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
        href="https://wa.me/923332288877"
        target="_blank"
        rel="noopener noreferrer"
        className="whatsapp-float no-print"
        aria-label="Chat on WhatsApp"
        title="Chat with us on WhatsApp"
      >
        <svg viewBox="0 0 32 32" width="26" height="26" fill="currentColor" aria-hidden="true">
          <path d="M16.004 2.667C8.64 2.667 2.667 8.64 2.667 16.004c0 2.352.616 4.648 1.787 6.672L2.667 29.333l6.827-1.787a13.28 13.28 0 0 0 6.51 1.691h.005c7.36 0 13.324-5.973 13.324-13.333 0-3.563-1.387-6.912-3.904-9.429a13.247 13.247 0 0 0-9.425-3.808zm7.765 18.896c-.325.917-1.909 1.755-2.64 1.867-.677.101-1.531.144-2.469-.155-.571-.181-1.301-.427-2.235-.832-3.936-1.701-6.507-5.664-6.704-5.925-.192-.261-1.6-2.128-1.6-4.059 0-1.931 1.013-2.88 1.371-3.275.363-.395.789-.491 1.051-.491.261 0 .523.005.752.016.245.011.571-.091.891.683.325.789 1.115 2.72 1.211 2.917.096.197.16.427.032.688-.128.261-.192.427-.389.656-.197.229-.416.512-.592.688-.197.197-.405.411-.176.805.229.395 1.024 1.691 2.203 2.741 1.515 1.349 2.789 1.771 3.184 1.968.395.197.624.165.853-.096.229-.261.987-1.152 1.248-1.547.261-.395.523-.325.885-.197.363.128 2.299 1.083 2.693 1.28.395.197.656.293.752.459.096.165.096.955-.229 1.872z" />
        </svg>
        <span className="whatsapp-float-label">WhatsApp</span>
      </a>
    </div>
  )
}

export default App
