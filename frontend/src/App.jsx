import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { useAuthStore } from './store/authStore';

// Auth
import Login          from './pages/Login';
import ChangePassword from './pages/shared/ChangePassword';

// Marketing
import MarketingDashboard from './pages/marketing/Dashboard';
import Leads              from './pages/marketing/Leads';
import Campaigns          from './pages/marketing/Campaigns';
import Analytics          from './pages/marketing/Analytics';
import MarketingCalendar  from './pages/marketing/CalendarPage';
import Team               from './pages/marketing/Team';
import Reports            from './pages/marketing/Reports';
import MarketingProfile   from './pages/marketing/Profile';

// Student Experience
import SEDashboard   from './pages/se/Dashboard';
import Incidents     from './pages/se/Incidents';
import Walkthroughs  from './pages/se/Walkthroughs';
import Behaviour     from './pages/se/Behaviour';
import EventReports  from './pages/se/EventReports';
import SEDispensary  from './pages/se/DispensaryView';
import SECalendar    from './pages/se/CalendarPage';
import SETeam        from './pages/se/Team';
import SEReports     from './pages/se/Reports';
import SEProfile     from './pages/se/Profile';

// Dispensary
import DispensaryDashboard from './pages/dispensary/Dashboard';
import Visits              from './pages/dispensary/Visits';
import Inventory           from './pages/dispensary/Inventory';
import Referrals           from './pages/dispensary/Referrals';
import Quotations          from './pages/dispensary/Quotations';
import DispensaryReports   from './pages/dispensary/Reports';
import DispensaryProfile   from './pages/dispensary/Profile';

function Guard({ roles, children }) {
  const { user } = useAuthStore();
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/login" replace />;
  return children;
}

const MKT  = ['global_marketing_head', 'campus_marketing_head'];
const SE   = ['global_student_exp_head', 'campus_student_exp_head'];
const DISP = ['nurse'];

export default function App() {
  const { user } = useAuthStore();

  function defaultRedirect() {
    if (!user) return '/login';
    if (MKT.includes(user.role))  return '/marketing';
    if (SE.includes(user.role))   return '/se';
    if (DISP.includes(user.role)) return '/dispensary';
    return '/login';
  }

  return (
    <BrowserRouter>
      <Toaster position="top-right" toastOptions={{ duration: 4000 }} />
      <Routes>
        <Route path="/"      element={<Navigate to={defaultRedirect()} replace />} />
        <Route path="/login" element={<Login />} />
        <Route path="/change-password" element={<ChangePassword />} />

        {/* ── MARKETING ── */}
        <Route path="/marketing"          element={<Guard roles={MKT}><MarketingDashboard /></Guard>} />
        <Route path="/marketing/leads"    element={<Guard roles={MKT}><Leads /></Guard>} />
        <Route path="/marketing/campaigns"element={<Guard roles={MKT}><Campaigns /></Guard>} />
        <Route path="/marketing/analytics"element={<Guard roles={MKT}><Analytics /></Guard>} />
        <Route path="/marketing/calendar" element={<Guard roles={MKT}><MarketingCalendar /></Guard>} />
        <Route path="/marketing/team"     element={<Guard roles={MKT}><Team /></Guard>} />
        <Route path="/marketing/reports"  element={<Guard roles={MKT}><Reports /></Guard>} />
        <Route path="/marketing/profile"  element={<Guard roles={MKT}><MarketingProfile /></Guard>} />

        {/* ── STUDENT EXPERIENCE ── */}
        <Route path="/se"                element={<Guard roles={SE}><SEDashboard /></Guard>} />
        <Route path="/se/incidents"      element={<Guard roles={SE}><Incidents /></Guard>} />
        <Route path="/se/walkthroughs"   element={<Guard roles={SE}><Walkthroughs /></Guard>} />
        <Route path="/se/behaviour"      element={<Guard roles={SE}><Behaviour /></Guard>} />
        <Route path="/se/events"         element={<Guard roles={SE}><EventReports /></Guard>} />
        <Route path="/se/dispensary"     element={<Guard roles={SE}><SEDispensary /></Guard>} />
        <Route path="/se/calendar"       element={<Guard roles={SE}><SECalendar /></Guard>} />
        <Route path="/se/team"           element={<Guard roles={SE}><SETeam /></Guard>} />
        <Route path="/se/reports"        element={<Guard roles={SE}><SEReports /></Guard>} />
        <Route path="/se/profile"        element={<Guard roles={SE}><SEProfile /></Guard>} />

        {/* ── DISPENSARY ── */}
        <Route path="/dispensary"             element={<Guard roles={DISP}><DispensaryDashboard /></Guard>} />
        <Route path="/dispensary/visits"      element={<Guard roles={DISP}><Visits /></Guard>} />
        <Route path="/dispensary/inventory"   element={<Guard roles={DISP}><Inventory /></Guard>} />
        <Route path="/dispensary/referrals"   element={<Guard roles={DISP}><Referrals /></Guard>} />
        <Route path="/dispensary/quotations"  element={<Guard roles={DISP}><Quotations /></Guard>} />
        <Route path="/dispensary/reports"     element={<Guard roles={DISP}><DispensaryReports /></Guard>} />
        <Route path="/dispensary/profile"     element={<Guard roles={DISP}><DispensaryProfile /></Guard>} />

        <Route path="*" element={<Navigate to={defaultRedirect()} replace />} />
      </Routes>
    </BrowserRouter>
  );
}
