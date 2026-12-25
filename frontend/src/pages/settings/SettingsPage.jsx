import { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Settings, Building, Plug, CreditCard, Shield, ChevronRight, Check, Loader2, Info, Users, UserPlus, KeyRound, Power, X } from 'lucide-react'
import { useAuthStore } from '../../lib/store'
import api from '../../lib/api'
import toast from 'react-hot-toast'
 
const TABS = [
  {k:'profile',  l:'Business Profile', icon:Building},
  {k:'integrations',l:'Integrations',  icon:Plug},
  {k:'billing',  l:'Billing & Plan',   icon:CreditCard},
  {k:'users',    l:'POS Users',        icon:Users, adminOnly:true},
  {k:'security', l:'Security',         icon:Shield},
]

const fmtKES = (n) => Number(n || 0).toLocaleString()
 
export default function SettingsPage() {
  const [searchParams] = useSearchParams()
  const [tab,setTab]    = useState(searchParams.get('tab') || 'profile')
  const { tenant,user, updateTenant, setAccess } = useAuthStore()
  const [form,setForm]  = useState({name:tenant?.name||'',phone:tenant?.phone||'',email:tenant?.email||'',kraPin:tenant?.kraPin||'',address:tenant?.address||''})
  const [saving,setSave]= useState(false)

  // Billing state
  const [catalog, setCatalog] = useState([])
  const [sub, setSub] = useState(null)
  const [billingLoading, setBillingLoading] = useState(true)
  const [billingError, setBillingError] = useState('')
  const [selected, setSelected] = useState([])
  const [phone, setPhone] = useState(tenant?.phone || '')
  const [paying, setPaying] = useState(false)

  // POS user management (OWNER / MANAGER only)
  const canManageUsers = ['OWNER', 'MANAGER'].includes(user?.role)
  const tabs = TABS.filter(t => !t.adminOnly || canManageUsers)
  const [posUsers, setPosUsers] = useState([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [userError, setUserError] = useState('')
  const [userForm, setUserForm] = useState({ name: '', email: '', phone: '', password: '' })
  const [creatingUser, setCreatingUser] = useState(false)
  const [resetTarget, setResetTarget] = useState(null)
  const [newPassword, setNewPassword] = useState('')

  const loadUsers = async () => {
    setUsersLoading(true); setUserError('')
    try {
      const r = await api.get('/users?role=CASHIER')
      setPosUsers(r.data || [])
    } catch (err) {
      setUserError(err.error || err.message || 'Failed to load POS users')
    } finally { setUsersLoading(false) }
  }

  useEffect(() => {
    if (canManageUsers && tab === 'users') loadUsers()
  }, [tab, canManageUsers])

  const createPosUser = async (e) => {
    e.preventDefault()
    if (!userForm.name.trim() || !userForm.email.trim()) return toast.error('Name and email are required')
    if (userForm.password.length < 6) return toast.error('Password must be at least 6 characters')
    setCreatingUser(true)
    try {
      await api.post('/users', userForm)
      toast.success('POS user created')
      setUserForm({ name: '', email: '', phone: '', password: '' })
      loadUsers()
    } catch (err) {
      toast.error(err.error || err.message || 'Could not create POS user')
    } finally { setCreatingUser(false) }
  }

  const togglePosUser = async (u) => {
    try {
      await api.patch('/users/' + u.id, { isActive: !u.isActive })
      toast.success(u.isActive ? 'POS user disabled' : 'POS user enabled')
      loadUsers()
    } catch (err) {
      toast.error(err.error || err.message || 'Could not update POS user')
    }
  }

  const resetPosPassword = async (e) => {
    e.preventDefault()
    if (newPassword.length < 6) return toast.error('Password must be at least 6 characters')
    try {
      await api.patch('/users/' + resetTarget.id, { password: newPassword })
      toast.success('Password reset for ' + resetTarget.name)
      setResetTarget(null)
      setNewPassword('')
    } catch (err) {
      toast.error(err.error || err.message || 'Could not reset password')
    }
  }
 
  const save = async (e) => {
    e.preventDefault(); setSave(true)
    try {
      const res = await api.patch('/auth/profile', form)
      if (res.data) {
        updateTenant(res.data)
        setForm({ name: res.data.name || '', phone: res.data.phone || '', email: res.data.email || '', kraPin: res.data.kraPin || '', address: res.data.address || '' })
      }
      toast.success('Profile updated')
    } catch (err) {
      toast.error(err.error || err.message || 'Could not update profile')
    } finally { setSave(false) }
  }

  const loadBilling = async () => {
    setBillingLoading(true); setBillingError('')
    try {
      const [catRes, statusRes] = await Promise.all([
        api.get('/bundles'),
        api.get('/subscription/status')
      ])
      const list = catRes.data || []
      const s = statusRes.data || null
      setCatalog(list)
      setSub(s)
      setSelected(((s && s.bundles) || []).map(b => b.id))
      if (s) {
        setAccess({ modules: s.modules || [], bundles: s.bundles || [], status: s.status, daysLeft: s.daysLeft, isExpired: s.isExpired })
        if (!phone && tenant?.phone) setPhone(tenant.phone)
      }
    } catch (err) {
      setBillingError(err.error || err.message || 'Failed to load billing information')
    } finally {
      setBillingLoading(false)
    }
  }

  useEffect(() => { loadBilling() }, [])
 
  const PAY_FEATS = {
    STARTER: {price:'KES 2,500/mo', features:['Retail & POS','Up to 5 users','M-Pesa Payments','Email support']},
    BUSINESS:{price:'KES 5,500/mo', features:['Any 3 modules','Up to 20 users','M-Pesa + eTIMS','Priority support']},
    ENTERPRISE:{price:'KES 12,000/mo',features:['All modules','Unlimited users','All integrations','Dedicated support','SLA 99.9%']},
  }
  const plan = PAY_FEATS[tenant?.plan||'STARTER']

  const discountRule = (sub && sub.discount) || { minBundles: 3, rate: 0.10 }
  const selectedBundles = catalog.filter(b => selected.includes(b.id))
  const subtotal = selectedBundles.reduce((sum, b) => sum + b.price, 0)
  const discountRate = selectedBundles.length >= (discountRule.minBundles || 3) ? (discountRule.rate || 0.1) : 0
  const discount = Math.round(subtotal * discountRate)
  const total = subtotal - discount
  const activeIds = new Set(((sub && sub.bundles) || []).map(b => b.id))

  const toggleBundle = (id) => {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const pay = async (e) => {
    e.preventDefault()
    if (selected.length === 0) return toast.error('Select at least one bundle')
    if (!phone.trim()) return toast.error('Enter your M-Pesa phone number')
    setPaying(true)
    try {
      const res = await api.post('/subscription/pay', { bundleIds: selected, phone: phone.trim() })
      toast.success(`M-Pesa prompt sent for KES ${fmtKES(res.amount)}. Enter your PIN to complete.`)
      if (res.plan && tenant) updateTenant({ ...tenant, plan: res.plan })
      await loadBilling()
    } catch (err) {
      toast.error(err.error || err.message || 'Could not start M-Pesa payment')
    } finally {
      setPaying(false)
    }
  }
 
  return (
    <div>
      <div className="mb-4"><h1 className="page-title">Settings</h1><p className="page-subtitle">Business profile · Integrations · Billing · POS Users · Security</p></div>
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-5">
        <div className="card p-3">
          {tabs.map(({k,l,icon:Icon})=>(
            <button key={k} onClick={()=>setTab(k)}
              className={"w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all mb-0.5 "+(tab===k?'bg-blue-600 text-white':'text-gray-600 hover:bg-gray-100')}>
              <Icon size={15}/><span className="flex-1 text-left">{l}</span><ChevronRight size={12} className="opacity-40"/>
            </button>
          ))}
        </div>
 
        <div className="xl:col-span-3 space-y-4">
          {tab==='profile'&&(
            <div className="card p-6">
              <h3 className="section-title mb-5">Business Information</h3>
              <form onSubmit={save} className="grid grid-cols-2 gap-4">
                {[{k:'name',l:'Business Name',ph:'Kamau & Sons Ltd'},{k:'phone',l:'Phone',ph:'0712345678'},{k:'email',l:'Email',ph:'admin@business.co.ke',span:2,type:'email'},{k:'kraPin',l:'KRA PIN',ph:'P051234567A'},{k:'address',l:'Physical Address',ph:'Nairobi, Kenya'}].map(({k,l,ph,type,span})=>(
                  <div key={k} className={span===2?'col-span-2':''}>
                    <label className="label">{l}</label>
                    <input className="input" placeholder={ph} type={type||'text'} value={form[k]} onChange={e=>setForm(f=>({...f,[k]:e.target.value}))}/>
                  </div>
                ))}
                <div className="col-span-2 flex justify-end">
                  <button type="submit" disabled={saving} className="btn-primary">{saving?'Saving...':'Save Changes'}</button>
                </div>
              </form>
            </div>
          )}
 
          {tab==='integrations'&&(
            <div className="space-y-3">
              {[
                {name:'M-Pesa Daraja',desc:'STK Push & B2C Salary Disbursement',icon:'📱',ok:!!tenant?.mpesaShortcode,detail:tenant?.mpesaShortcode?'Shortcode: '+tenant.mpesaShortcode:'Not configured'},
                {name:'KRA eTIMS',desc:'VAT Invoice Submission & Compliance',icon:'🏛️',ok:!!tenant?.kraPin,detail:tenant?.kraPin?'KRA PIN: '+tenant.kraPin:'Add KRA PIN in Business Profile'},
                {name:"Africa's Talking SMS",desc:'Bulk SMS — Payslips, Rent, Fee Reminders',icon:'💬',ok:true,detail:'Sandbox active · Add API key for production'},
                {name:'PAYE Engine',desc:'Finance Act 2024/25 · 5 Tax Bands',icon:'💰',ok:true,detail:'Auto-calculates on every payroll run'},
                {name:'SHA / NHIF',desc:'2.75% of Gross · Effective Oct 2024',icon:'🏥',ok:true,detail:'SHA replaced NHIF from October 2024'},
                {name:'NSSF Act 2013',desc:'Tier I (KES 420) + Tier II',icon:'🛡️',ok:true,detail:'Employee + Employer contributions'},
              ].map(({name,desc,icon,ok,detail})=>(
                <div key={name} className="card p-4 flex items-center gap-4">
                  <span className="text-2xl w-10 flex-shrink-0 text-center">{icon}</span>
                  <div className="flex-1">
                    <p className="font-semibold text-gray-900 text-sm">{name}</p>
                    <p className="text-xs text-gray-500">{desc}</p>
                    <p className={`text-xs mt-0.5 ${ok?'text-emerald-600':'text-amber-600'}`}>{detail}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-semibold px-2 py-1 rounded-full ${ok?'bg-emerald-100 text-emerald-700':'bg-amber-100 text-amber-700'}`}>{ok?'Active':'Setup'}</span>
                    {!ok&&<button className="btn-primary btn-sm">Configure</button>}
                  </div>
                </div>
              ))}
            </div>
          )}
 
          {tab==='billing'&&(
            <div className="space-y-4">
              {/* Current subscription */}
              <div className="rounded-2xl p-6 text-white" style={{background:'linear-gradient(135deg,#0f172a,#1e3a5f)'}}>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-slate-400 text-sm">Current Subscription</p>
                    <p className="text-3xl font-bold mt-1">
                      {sub ? (sub.status === 'TRIAL' ? 'Free Trial' : sub.status === 'ACTIVE' ? 'Active' : sub.status) : (tenant?.plan || 'STARTER')}
                    </p>
                    {sub && (
                      <p className="text-sm text-blue-300 mt-1">
                        {sub.status === 'TRIAL'
                          ? `${sub.daysLeft} day${sub.daysLeft === 1 ? '' : 's'} left · all bundles included`
                          : `Renews ${new Date(sub.currentPeriodEnd).toLocaleDateString()} · ${sub.daysLeft} day${sub.daysLeft === 1 ? '' : 's'} left`}
                      </p>
                    )}
                    {!sub && <p className="text-xl text-blue-300 mt-1">{plan.price}</p>}
                  </div>
                  {sub && (
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${sub.status === 'ACTIVE' ? 'bg-emerald-500/20 text-emerald-300' : sub.status === 'TRIAL' ? 'bg-blue-500/20 text-blue-200' : 'bg-amber-500/20 text-amber-200'}`}>
                      {sub.status}
                    </span>
                  )}
                </div>
                {sub && (sub.bundles || []).length > 0 && (
                  <div className="mt-4">
                    <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-2">Included bundles</p>
                    <div className="flex flex-wrap gap-2">
                      {sub.bundles.map(b => (
                        <span key={b.id} className="text-xs font-medium px-2.5 py-1 rounded-full bg-white/10 text-slate-200">✓ {b.name}</span>
                      ))}
                    </div>
                  </div>
                )}
                {sub && sub.status === 'TRIAL' && !sub.isExpired && (
                  <div className="mt-4 flex items-start gap-2 rounded-lg bg-white/10 px-3 py-2 text-xs text-slate-200">
                    <Info size={14} className="mt-0.5 flex-shrink-0 text-blue-300" />
                    <span>You can subscribe any time during your trial. Pick your bundles below — your paid month starts the day you pay and replaces the trial.</span>
                  </div>
                )}
                {sub && sub.isExpired && (
                  <p className="mt-4 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                    Your {sub.status === 'TRIAL' ? 'trial' : 'subscription'} has expired. Select the bundles you want below to reactivate access.
                  </p>
                )}
              </div>

              {billingError && (
                <div className="card p-4 flex items-center justify-between gap-3">
                  <p className="text-sm text-red-600">{billingError}</p>
                  <button onClick={loadBilling} className="btn-secondary btn-sm">Retry</button>
                </div>
              )}

              {/* Bundle picker */}
              <form onSubmit={pay} className="card p-6 space-y-4">
                <div>
                  <h3 className="section-title">Choose your bundles</h3>
                  <p className="text-xs text-gray-500 mt-0.5">Pick one, several, or all bundles. You pay once with M-Pesa for everything selected.</p>
                </div>

                {billingLoading && catalog.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-gray-400 text-sm">
                    <Loader2 size={16} className="animate-spin" /> Loading bundles...
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {catalog.map(b => {
                      const on = selected.includes(b.id)
                      return (
                        <button type="button" key={b.id} onClick={() => toggleBundle(b.id)}
                          className={'text-left rounded-xl border-2 p-4 transition-all ' + (on ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:border-gray-300')}>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-semibold text-gray-900 text-sm">{b.name}</p>
                              {b.description && <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">{b.description}</p>}
                            </div>
                            <span className={'w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ' + (on ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 bg-white')}>
                              {on && <Check size={12} />}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-3">
                            <p className="text-sm font-bold text-gray-900">KES {fmtKES(b.price)}<span className="text-xs font-normal text-gray-500">/mo</span></p>
                            {activeIds.has(b.id) && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700">Active</span>}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}

                {/* Summary */}
                <div className="rounded-xl bg-gray-50 p-4 space-y-1.5 text-sm">
                  <div className="flex justify-between text-gray-600">
                    <span>Subtotal ({selectedBundles.length} bundle{selectedBundles.length === 1 ? '' : 's'})</span>
                    <span>KES {fmtKES(subtotal)}</span>
                  </div>
                  {discount > 0 && (
                    <div className="flex justify-between text-emerald-600 font-medium">
                      <span>Multi-bundle discount ({Math.round(discountRate * 100)}% off)</span>
                      <span>− KES {fmtKES(discount)}</span>
                    </div>
                  )}
                  {discount === 0 && subtotal > 0 && (
                    <p className="text-xs text-gray-400">Pick {discountRule.minBundles}+ bundles in one checkout to save {Math.round((discountRule.rate || 0.1) * 100)}%.</p>
                  )}
                  <div className="flex justify-between pt-2 border-t border-gray-200 text-base font-bold text-gray-900">
                    <span>Total / month</span>
                    <span>KES {fmtKES(total)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label className="label">M-Pesa phone number</label>
                    <input className="input" placeholder="0712345678" value={phone} onChange={e => setPhone(e.target.value)} />
                  </div>
                  <button type="submit" disabled={paying || selected.length === 0 || !phone.trim()}
                    className="btn-primary w-full flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed">
                    {paying
                      ? <><Loader2 size={15} className="animate-spin" /> Sending M-Pesa request...</>
                      : `${sub?.status === 'TRIAL' && !sub?.isExpired ? 'Subscribe now' : 'Pay'} · KES ${fmtKES(total)} with M-Pesa`}
                  </button>
                </div>
                <p className="text-[11px] text-gray-400">
                  Prices are in KES per month. Buying {discountRule.minBundles}+ bundles gives {Math.round((discountRule.rate || 0.1) * 100)}% off, applied automatically at checkout. Your selection replaces the current month&apos;s bundles.
                </p>
              </form>
            </div>
          )}
 
          {tab==='users'&&canManageUsers&&(
            <div className="space-y-4">
              <div className="card p-6">
                <div className="flex items-start gap-3 mb-5">
                  <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0"><Users size={17}/></div>
                  <div>
                    <h3 className="section-title">Create POS User</h3>
                    <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                      Give an employee their own login for the Point of Sale on another computer. POS users only see the POS screen to make sales — they cannot manage products, view reports, access finance or change settings.
                    </p>
                  </div>
                </div>
                <form onSubmit={createPosUser} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="label">Full Name *</label>
                    <input className="input" required placeholder="e.g. Jane Wanjiku" value={userForm.name} onChange={e => setUserForm(f => ({ ...f, name: e.target.value }))}/>
                  </div>
                  <div>
                    <label className="label">Phone</label>
                    <input className="input" placeholder="0712345678" value={userForm.phone} onChange={e => setUserForm(f => ({ ...f, phone: e.target.value }))}/>
                  </div>
                  <div>
                    <label className="label">Login Email *</label>
                    <input className="input" type="email" required placeholder="cashier@business.co.ke" value={userForm.email} onChange={e => setUserForm(f => ({ ...f, email: e.target.value }))}/>
                  </div>
                  <div>
                    <label className="label">Password *</label>
                    <input className="input" type="password" required minLength={6} placeholder="At least 6 characters" value={userForm.password} onChange={e => setUserForm(f => ({ ...f, password: e.target.value }))}/>
                  </div>
                  <div className="sm:col-span-2 flex justify-end">
                    <button type="submit" disabled={creatingUser} className="btn-primary flex items-center gap-2 disabled:opacity-60">
                      {creatingUser ? <><Loader2 size={14} className="animate-spin"/>Creating...</> : <><UserPlus size={14}/>Create POS User</>}
                    </button>
                  </div>
                </form>
              </div>

              <div className="card p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="section-title">POS Users</h3>
                    <p className="text-xs text-gray-500 mt-0.5">Staff who can sign in and make sales at the Point of Sale.</p>
                  </div>
                  <button onClick={loadUsers} className="btn-secondary btn-sm">Refresh</button>
                </div>
                {userError && <p className="text-sm text-red-600 mb-3">{userError}</p>}
                {usersLoading && posUsers.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-gray-400 text-sm"><Loader2 size={16} className="animate-spin"/>Loading POS users...</div>
                ) : posUsers.length === 0 ? (
                  <div className="text-center py-8 text-gray-400">
                    <Users size={28} className="mx-auto mb-2 opacity-30"/>
                    <p className="text-sm">No POS users yet</p>
                    <p className="text-xs mt-0.5">Create one above to let an employee make sales on another computer.</p>
                  </div>
                ) : (
                  <div>
                    {posUsers.map(u => (
                      <div key={u.id} className="flex items-center gap-3 py-3 border-b border-gray-100 last:border-0 flex-wrap">
                        <div className="w-9 h-9 rounded-full bg-blue-50 text-blue-700 flex items-center justify-center text-xs font-bold flex-shrink-0">
                          {(u.name || '?').split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-900 truncate">{u.name}</p>
                          <p className="text-xs text-gray-500 truncate">{u.email}{u.phone ? ' · ' + u.phone : ''}</p>
                        </div>
                        <span className={'badge ' + (u.isActive ? 'badge-green' : 'badge-gray')}>{u.isActive ? 'Active' : 'Disabled'}</span>
                        <button onClick={() => { setResetTarget(u); setNewPassword('') }} className="btn-secondary btn-sm flex items-center gap-1"><KeyRound size={12}/>Reset Password</button>
                        <button onClick={() => togglePosUser(u)} className={'btn-sm flex items-center gap-1 ' + (u.isActive ? 'btn-secondary text-red-600' : 'btn-primary')}><Power size={12}/>{u.isActive ? 'Disable' : 'Enable'}</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab==='security'&&(
            <div className="card p-6 space-y-4">
              <h3 className="section-title">Security Settings</h3>
              <div className="space-y-3">
                {[{l:'Change Password',d:'Update your account password'},{l:'Two-Factor Authentication',d:'Add extra security layer'},{l:'Active Sessions',d:'View and manage login sessions'},{l:'Audit Log',d:'See recent account activity'}].map(({l,d})=>(
                  <div key={l} className="flex items-center justify-between py-3 border-b border-gray-100">
                    <div><p className="font-medium text-gray-900 text-sm">{l}</p><p className="text-xs text-gray-500">{d}</p></div>
                    <button className="btn-secondary btn-sm">Manage</button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-gray-900">Reset Password</h3>
              <button onClick={() => { setResetTarget(null); setNewPassword('') }} className="text-gray-400 hover:text-gray-600"><X size={18}/></button>
            </div>
            <p className="text-xs text-gray-500 mb-4">Set a new password for <span className="font-semibold text-gray-700">{resetTarget.name}</span>.</p>
            <form onSubmit={resetPosPassword} className="space-y-3">
              <div>
                <label className="label">New Password *</label>
                <input className="input" type="password" minLength={6} required autoFocus placeholder="At least 6 characters"
                  value={newPassword} onChange={e => setNewPassword(e.target.value)}/>
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => { setResetTarget(null); setNewPassword('') }} className="btn-secondary flex-1">Cancel</button>
                <button type="submit" className="btn-primary flex-1">Reset Password</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
