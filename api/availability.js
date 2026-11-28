export default async function handler(req, res) {
  const qs = req.url?.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
  const upstream = `https://interview-booking-fns.vercel.app/api/availability${qs}`
  try {
    const response = await fetch(upstream, {
      method: req.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
    })
    const text = await response.text()
    res.status(response.status).setHeader('Content-Type', 'application/json').send(text)
  } catch (err) {
    res.status(502).json({ ok: false, error: String(err) })
  }
}
