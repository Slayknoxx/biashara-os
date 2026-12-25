import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuthStore } from './lib/store'
import Layout from './components/layout/Layout'
import Login from './pages/auth/Login'
import Register from './pages/auth/Register'
import Dashboard from './pages/dashboard/Dashboard'
import RetailPage from './pages/retail/RetailPage'
import InventoryPage from './pages/inventory/InventoryPage'
import PayrollPage from './pages/payroll/PayrollPage'
import RentalsPage from './pages/rentals/RentalsPage'
import FinancePage from './pages/finance/FinancePage'
import CRMPage from './pages/crm/CRMPage'
import ReportsPage from './pages/reports/ReportsPage'
import SettingsPage from './pages/settings/SettingsPage'
 
function Guard({ children }) {
  const token = useAuthStore(s => s.token)
  return token ? children : <Navigate to="/login" replace />
}

function AdminOnly({ children }) {
  const user = useAuthStore(s => s.user)
  if (user?.role === 'CASHIER') return <Navigate to="/retail" replace />
  return children
}
 
export default function App() {
  return (
    <Routes>
      <Route path="/login"    element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/" element={<Guard><Layout /></Guard>}>
        <Route index element={<AdminOnly><Dashboard /></AdminOnly>} />
        <Route path="retail/*"    element={<RetailPage />} />
        <Route path="inventory/*" element={<AdminOnly><InventoryPage /></AdminOnly>} />
        <Route path="payroll/*"   element={<AdminOnly><PayrollPage /></AdminOnly>} />
        <Route path="rentals/*"   element={<AdminOnly><RentalsPage /></AdminOnly>} />
        <Route path="finance/*"   element={<AdminOnly><FinancePage /></AdminOnly>} />
        <Route path="crm/*"       element={<AdminOnly><CRMPage /></AdminOnly>} />
        <Route path="reports/*"   element={<AdminOnly><ReportsPage /></AdminOnly>} />
        <Route path="settings/*"  element={<AdminOnly><SettingsPage /></AdminOnly>} />
        <Route path="hr/*"        element={<AdminOnly><PayrollPage /></AdminOnly>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
