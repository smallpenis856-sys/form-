export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }
  try {
    const response = await fetch('https://interview-booking-fns.vercel.app/api/book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}),
    })
    const text = await response.text()
    res.status(response.status).setHeader('Content-Type', 'application/json').send(text)
  } catch (err) {
    res.status(502).json({ ok: false, error: String(err) })
  }
}
