import axios from 'axios'
 
const API_URL = import.meta.env.VITE_API_URL || '/api'
 
function getToken() {
  try {
    const direct = localStorage.getItem('token')
    if (direct && direct !== 'null' && direct !== 'undefined') return direct
    const stored = localStorage.getItem('biashara-auth')
    if (stored) {
      const parsed = JSON.parse(stored)
      const token = parsed?.state?.token
      if (token && token !== 'null') return token
    }
  } catch {}
  return null
}
 
const api = axios.create({
  baseURL: API_URL,
  timeout: 30000,
  headers: { "ngrok-skip-browser-warning": "69420", 'Content-Type': 'application/json' }
})
 
api.interceptors.request.use(config => {
  const token = getToken()
  if (token) config.headers.Authorization = 'Bearer ' + token
  return config
}, err => Promise.reject(err))
 
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const NETWORK_ERROR_MESSAGE = 'Cannot reach the server. Please make sure the backend is running and try again.'
const TIMEOUT_ERROR_MESSAGE = 'The server took too long to respond. Please try again.'

const isIdempotent = (method) => ['get', 'head', 'options'].includes(String(method || 'get').toLowerCase())

api.interceptors.response.use(
  res => res.data,
  async err => {
    const status = err.response?.status
    const method = err.config?.method || 'get'
    const isNetwork = !err.response
    const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' || /timeout/i.test(err.message || '')
    const isProxyDown = [502, 503, 504].includes(status)

    // Transient connection failures (API starting up / brief restart): retry safe reads once.
    if ((isNetwork || isProxyDown) && isIdempotent(method) && !err.config?._retried) {
      err.config._retried = true
      await sleep(1500)
      return api.request(err.config)
    }

    if (status === 401) {
      localStorage.removeItem('token')
      localStorage.removeItem('biashara-auth')
      if (!window.location.pathname.includes('/login')) {
        window.location.href = '/login'
      }
    }

    if (isTimeout) {
      return Promise.reject({ success: false, error: TIMEOUT_ERROR_MESSAGE, isTimeout: true })
    }

    if (isNetwork || isProxyDown) {
      return Promise.reject({ success: false, error: NETWORK_ERROR_MESSAGE, isNetworkError: true })
    }

    const body = err.response?.data
    if (body && typeof body === 'object') return Promise.reject(body)
    if (typeof body === 'string' && body.trim() && !/^\s*</.test(body)) {
      return Promise.reject({ success: false, error: body })
    }
    return Promise.reject({ success: false, error: err.message || 'Something went wrong. Please try again.' })
  }
)
 
export default api
