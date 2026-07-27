// Marketing Analytics, Calendar, Team, Reports, Profile

import { useEffect, useState } from 'react';
import { Plus, ChevronLeft, ChevronRight, UserPlus, BarChart2, Share2 } from 'lucide-react';
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import api from '../../utils/api';
import { getCampuses } from '../../utils/referenceData';
import Layout from '../../components/shared/Layout';
import { Section, PageHeader, PeriodToggle, Spinner, Modal, Field, Input, Select, Btn, Table, Badge, ExportMenu } from '../../components/shared/UI';
import ProfileBase from '../../components/shared/ProfileBase';
import toast from 'react-hot-toast';
import { useAuthStore } from '../../store/authStore';
import { BRAND } from '../../theme';
// Loaded on demand (not statically) — jsPDF/xlsx/docx are ~1MB combined, and most
// visits to this page never click Export.

// Fixed brand colors for the platforms we know about; anything unrecognized
// (a newly-connected channel, say) still gets a color, just cycled from the
// fallback list instead of dropped.
const PLATFORM_COLORS = {
  facebook: '#1877F2', instagram: '#E1306C', tiktok: '#111111', twitter: '#1DA1F2',
  youtube: '#FF0000', linkedin: '#0A66C2', pinterest: '#E60023', google_business: BRAND.gold,
};
const PLATFORM_COLOR_FALLBACK = [BRAND.electricBlue, BRAND.gold, '#16a085', BRAND.lightBlue, BRAND.silver];
function platformColor(platform, i) {
  return PLATFORM_COLORS[platform] || PLATFORM_COLOR_FALLBACK[i % PLATFORM_COLOR_FALLBACK.length];
}

// ── ANALYTICS ─────────────────────────────────────────────────
export function Analytics() {
  const [data, setData]     = useState(null);
  const [social, setSocial] = useState([]);
  const [period, setPeriod] = useState('monthly');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      api.get(`/marketing/analytics?period=${period}`),
      api.get(`/marketing/social?period=${period}`),
    ]).then(([a, s]) => { setData(a.data); setSocial(s.data || []); setLoading(false); })
      .catch(() => toast.error('Failed to load.'));
  }, [period]);

  if (loading) return <Layout module="marketing"><Spinner /></Layout>;

  const conv = data?.conversion || {};
  const platforms = [...new Set(social.map(r => r.platform))];

  // social rows come one-per-platform-per-day; reshape into one row per date
  // with per-platform reach/impressions columns so recharts can draw a
  // separate line per platform on a shared timeline.
  const socialTrendByDate = {};
  for (const r of social) {
    const d = r.date?.slice(0, 10);
    if (!d) continue;
    (socialTrendByDate[d] ||= { date: d })[`${r.platform}_reach`] = parseInt(r.reach || 0);
    socialTrendByDate[d][`${r.platform}_impressions`] = parseInt(r.impressions || 0);
  }
  const socialTrend = Object.values(socialTrendByDate).sort((a, b) => a.date.localeCompare(b.date));

  // social rows are ORDER BY date DESC from the API, so the first row seen
  // per platform below is its most recent — that's what we want for followers.
  const socialBreakdown = platforms.map(platform => {
    const rows = social.filter(r => r.platform === platform);
    return {
      platform,
      followers: parseInt(rows[0]?.followers || 0),
      reach: rows.reduce((sum, r) => sum + parseInt(r.reach || 0), 0),
      impressions: rows.reduce((sum, r) => sum + parseInt(r.impressions || 0), 0),
      posts: rows.reduce((sum, r) => sum + parseInt(r.posts_count || 0), 0),
      engagement: rows.length ? (rows.reduce((sum, r) => sum + parseFloat(r.engagement_rate || 0), 0) / rows.length).toFixed(2) : '0.00',
    };
  });
  const total = parseInt(conv.total_leads || 0);
  const funnelSteps = [
    { name: 'Interested Lead', value: total, fill: BRAND.electricBlue },
    { name: 'Tour Booked',     value: parseInt(conv.tour_rate || 0), fill: BRAND.gold },
    { name: 'Interview',       value: parseInt(conv.interview_rate || 0), fill: '#16a085' },
    { name: 'Register',       value: parseInt(conv.form_rate || 0), fill: BRAND.lightBlue },
    { name: 'Enrolled',       value: parseInt(conv.enrolled_rate || 0), fill: BRAND.silver },
    { name: 'Paid',           value: parseInt(conv.paid_rate || 0), fill: BRAND.electricBlue },
  ];

  return (
    <Layout module="marketing">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <PageHeader title="Analytics & Insights" sub="Funnel performance and trends" />
        <PeriodToggle value={period} onChange={setPeriod} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <Section title="Conversion Funnel">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {funnelSteps.map((s, i) => (
              <div key={s.name} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 100, fontSize: 12, color: BRAND.silver, textAlign: 'right' }}>{s.name}</div>
                <div style={{ flex: 1, height: 28, background: `${BRAND.silver}14`, borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${total > 0 ? (s.value/total)*100 : 0}%`, background: s.fill, borderRadius: 4, display: 'flex', alignItems: 'center', paddingLeft: 8, color: 'white', fontSize: 12, fontWeight: 700, transition: 'width 0.5s' }}>
                    {s.value > 0 ? s.value : ''}
                  </div>
                </div>
                <div style={{ width: 48, fontSize: 12, color: BRAND.silver, textAlign: 'right' }}>
                  {total > 0 ? ((s.value/total)*100).toFixed(0) : 0}%
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Lead Source Effectiveness">
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={data?.sources || []} margin={{ left: -10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={`${BRAND.silver}26`}/>
              <XAxis dataKey="source" tick={{ fontSize: 10 }} tickFormatter={v => v?.replace('_',' ')}/>
              <YAxis tick={{ fontSize: 11 }}/>
              <Tooltip/>
              <Legend/>
              <Bar dataKey="count" name="Leads" fill={BRAND.electricBlue} radius={[3,3,0,0]}/>
              <Bar dataKey="conversions" name="Converted" fill={BRAND.gold} radius={[3,3,0,0]}/>
            </BarChart>
          </ResponsiveContainer>
        </Section>
      </div>

      <Section title="Lead Trend Over Time">
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={data?.trend || []}>
            <CartesianGrid strokeDasharray="3 3" stroke={`${BRAND.silver}26`}/>
            <XAxis dataKey="period" tick={{ fontSize: 11 }} tickFormatter={v => v ? new Date(v).toLocaleDateString('en-GB',{day:'2-digit',month:'short'}) : ''}/>
            <YAxis tick={{ fontSize: 11 }}/>
            <Tooltip/>
            <Legend/>
            <Line type="monotone" dataKey="leads" stroke={BRAND.electricBlue} name="Leads" strokeWidth={2} dot={false}/>
            <Line type="monotone" dataKey="paid" stroke={BRAND.gold} name="Admission Paid" strokeWidth={2} dot={false}/>
          </LineChart>
        </ResponsiveContainer>
      </Section>

      <Section title="Social Media Performance">
        {platforms.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 40, color: BRAND.silver, fontSize: 14 }}>
            <Share2 size={32} style={{ marginBottom: 8, opacity: 0.4 }}/>
            <div>No social data yet — connect Buffer or add manual data</div>
          </div>
        ) : (
          <>
            {/* Per-platform totals for the selected period */}
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${platforms.length}, 1fr)`, gap: 12, marginBottom: 20 }}>
              {socialBreakdown.map((s, i) => (
                <div key={s.platform} style={{ background: `${BRAND.silver}0D`, borderRadius: 10, padding: '12px 14px', borderTop: `3px solid ${platformColor(s.platform, i)}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: platformColor(s.platform, i) }}/>
                    <span style={{ fontSize: 13, fontWeight: 700, color: BRAND.black, textTransform: 'capitalize' }}>{s.platform.replace(/_/g,' ')}</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11, color: BRAND.silver }}>
                    <div><strong style={{ color: BRAND.black, fontSize: 14 }}>{s.followers.toLocaleString()}</strong><br/>Followers</div>
                    <div><strong style={{ color: BRAND.black, fontSize: 14 }}>{s.reach.toLocaleString()}</strong><br/>Reach</div>
                    <div><strong style={{ color: BRAND.black, fontSize: 14 }}>{s.impressions.toLocaleString()}</strong><br/>Impressions</div>
                    <div><strong style={{ color: BRAND.black, fontSize: 14 }}>{s.engagement}%</strong><br/>Eng. Rate</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Daily reach (solid) and impressions (dashed) per platform */}
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={socialTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke={`${BRAND.silver}26`}/>
                <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={v => v ? new Date(v).toLocaleDateString('en-GB',{day:'2-digit',month:'short'}) : ''}/>
                <YAxis tick={{ fontSize: 11 }}/>
                <Tooltip labelFormatter={v => new Date(v).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'})}/>
                <Legend/>
                {platforms.map((p, i) => (
                  <Line key={`${p}_reach`} type="monotone" dataKey={`${p}_reach`} stroke={platformColor(p, i)} name={`${p.replace(/_/g,' ')} reach`} strokeWidth={2} dot={false}/>
                ))}
                {platforms.map((p, i) => (
                  <Line key={`${p}_impressions`} type="monotone" dataKey={`${p}_impressions`} stroke={platformColor(p, i)} strokeDasharray="4 3" name={`${p.replace(/_/g,' ')} impressions`} strokeWidth={1.5} dot={false}/>
                ))}
              </LineChart>
            </ResponsiveContainer>
          </>
        )}
      </Section>
    </Layout>
  );
}

// ── CALENDAR ──────────────────────────────────────────────────
export function MarketingCalendar() {
  const [events, setEvents]   = useState([]);
  const [month, setMonth]     = useState(new Date());
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm]       = useState({ title:'', event_type:'open_day', start_date:'', location:'' });

  useEffect(() => { api.get('/marketing/events').then(r => setEvents(r.data)).catch(() => {}); }, []);

  async function save(e) {
    e.preventDefault();
    try { await api.post('/marketing/events', form); toast.success('Event added.'); setAddOpen(false); setEvents([]); api.get('/marketing/events').then(r => setEvents(r.data)); }
    catch { toast.error('Failed to save.'); }
  }

  const year = month.getFullYear(), mo = month.getMonth();
  const firstDay = new Date(year, mo, 1).getDay();
  const daysInMonth = new Date(year, mo + 1, 0).getDate();
  const monthName = month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  const EVENT_COLORS = { open_day: BRAND.electricBlue, term_start: BRAND.gold, term_end: BRAND.lightBlue, sports_day: BRAND.silver, cultural_day: BRAND.electricBlue, other: BRAND.gold };

  function getEventsForDay(d) {
    const dateStr = `${year}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    return events.filter(e => e.start_date?.slice(0,10) === dateStr);
  }

  return (
    <Layout module="marketing">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: BRAND.black }}>School Events</h1>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button onClick={() => setMonth(new Date(year, mo-1, 1))} style={{ background: `${BRAND.silver}14`, border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer' }}><ChevronLeft size={16}/></button>
            <span style={{ fontSize: 14, fontWeight: 600, minWidth: 140, textAlign: 'center' }}>{monthName}</span>
            <button onClick={() => setMonth(new Date(year, mo+1, 1))} style={{ background: `${BRAND.silver}14`, border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer' }}><ChevronRight size={16}/></button>
          </div>
        </div>
        <Btn onClick={() => setAddOpen(true)}><Plus size={15}/>Add Event</Btn>
      </div>

      <div style={{ background: 'white', borderRadius: 12, boxShadow: '0 1px 4px rgba(0,0,0,0.07)', overflow: 'hidden' }}>
        {/* Day headers */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', background: `${BRAND.silver}0D`, borderBottom: `1px solid ${BRAND.silver}40` }}>
          {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => (
            <div key={d} style={{ padding: '10px', textAlign: 'center', fontSize: 12, fontWeight: 700, color: BRAND.silver }}>{d}</div>
          ))}
        </div>
        {/* Calendar grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)' }}>
          {Array.from({ length: firstDay }).map((_,i) => <div key={`e${i}`} style={{ minHeight: 100, borderBottom: `1px solid ${BRAND.silver}26`, borderRight: `1px solid ${BRAND.silver}26`, background: `${BRAND.silver}0D` }}/>)}
          {Array.from({ length: daysInMonth }).map((_,i) => {
            const d = i+1;
            const dayEvents = getEventsForDay(d);
            const isToday = new Date().getDate() === d && new Date().getMonth() === mo && new Date().getFullYear() === year;
            return (
              <div key={d} style={{ minHeight: 100, padding: 6, borderBottom: `1px solid ${BRAND.silver}26`, borderRight: `1px solid ${BRAND.silver}26`, background: isToday ? `${BRAND.lightBlue}26` : 'white' }}>
                <div style={{ fontSize: 12, fontWeight: isToday ? 700 : 400, marginBottom: 4,
                  width: 24, height: 24, borderRadius: '50%', background: isToday ? BRAND.electricBlue : 'transparent',
                  color: isToday ? 'white' : BRAND.black, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{d}</div>
                {dayEvents.map(ev => (
                  <div key={ev.id} title={ev.title} style={{ fontSize: 10, padding: '2px 5px', borderRadius: 3, marginBottom: 2, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', background: (EVENT_COLORS[ev.event_type] || BRAND.silver) + '20', color: EVENT_COLORS[ev.event_type] || BRAND.silver }}>
                    {ev.title}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add School Event">
        <form onSubmit={save}>
          <Field label="Event Title" required><Input value={form.title} onChange={e => setForm(f=>({...f,title:e.target.value}))} required /></Field>
          <Field label="Event Type">
            <Select value={form.event_type} onChange={e => setForm(f=>({...f,event_type:e.target.value}))}>
              {['open_day','term_start','term_end','sports_day','cultural_day','club_event','trip','welfare_day','public_holiday','other'].map(t=><option key={t} value={t}>{t.replace(/_/g,' ')}</option>)}
            </Select>
          </Field>
          <Field label="Date" required><Input type="date" value={form.start_date} onChange={e => setForm(f=>({...f,start_date:e.target.value}))} required /></Field>
          <Field label="Location"><Input value={form.location} onChange={e => setForm(f=>({...f,location:e.target.value}))} /></Field>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <Btn variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Btn>
            <Btn type="submit">Add Event</Btn>
          </div>
        </form>
      </Modal>
    </Layout>
  );
}

// ── TEAM ──────────────────────────────────────────────────────
export function Team() {
  const { user } = useAuthStore();
  const [users, setUsers]     = useState([]);
  const [campuses, setCampuses] = useState([]);
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm]       = useState({ name:'', email:'', role:'campus_marketing_head', campus_id:'' });

  useEffect(() => {
    api.get('/admin/users').then(r => setUsers(r.data)).catch(() => {});
    getCampuses().then(setCampuses).catch(() => {});
  }, []);

  async function addUser(e) {
    e.preventDefault();
    try {
      const { data } = await api.post('/admin/users', form);
      toast.success(`User created. Default password: ${data.defaultPassword}`);
      setAddOpen(false); api.get('/admin/users').then(r => setUsers(r.data));
    } catch (err) { toast.error(err.response?.data?.error || 'Failed to create.'); }
  }

  async function deactivate(id) {
    if (!confirm('Deactivate this user?')) return;
    try { await api.patch(`/admin/users/${id}`, { is_active: false }); api.get('/admin/users').then(r => setUsers(r.data)); }
    catch { toast.error('Failed.'); }
  }

  async function resetPwd(id) {
    if (!confirm('Reset this user to the default password?')) return;
    try { const { data } = await api.patch(`/auth/reset-password/${id}`); toast.success(`Password reset to: ${data.defaultPassword}`); }
    catch { toast.error('Failed.'); }
  }

  const cols = [
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email' },
    { key: 'role', label: 'Role', render: r => <Badge status={r.is_active ? 'active' : 'declined'} label={r.role?.replace(/_/g,' ')} /> },
    { key: 'campus_name', label: 'Campus' },
    { key: 'last_login', label: 'Last Login', render: r => r.last_login ? new Date(r.last_login).toLocaleDateString('en-GB') : 'Never' },
    { key: 'actions', label: '', render: r => (
      <div style={{ display: 'flex', gap: 6 }}>
        <Btn variant="secondary" small onClick={() => resetPwd(r.id)}>Reset Pwd</Btn>
        {r.is_active ? <Btn variant="danger" small onClick={() => deactivate(r.id)}>Deactivate</Btn> : <span style={{ fontSize: 11, color: BRAND.silver }}>Inactive</span>}
      </div>
    )},
  ];

  if (user?.role !== 'global_marketing_head') return <Layout module="marketing"><div style={{ padding: 40, color: BRAND.silver, textAlign: 'center' }}>Only the Global Marketing Head can manage team members.</div></Layout>;

  return (
    <Layout module="marketing">
      <PageHeader title="Team Management" sub={`${users.length} users`} action={<Btn onClick={() => setAddOpen(true)}><UserPlus size={15}/>Add User</Btn>}/>
      <div style={{ background: 'white', borderRadius: 12, boxShadow: '0 1px 4px rgba(0,0,0,0.07)', overflow: 'hidden' }}>
        <Table cols={cols} rows={users} keyFn={r => r.id}/>
      </div>
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add Team Member">
        <form onSubmit={addUser}>
          <Field label="Full Name" required><Input value={form.name} onChange={e => setForm(f=>({...f,name:e.target.value}))} required /></Field>
          <Field label="Email" required hint="Must be @silverleaf.co.tz"><Input type="email" value={form.email} onChange={e => setForm(f=>({...f,email:e.target.value}))} required /></Field>
          <Field label="Role"><Select value={form.role} onChange={e => setForm(f=>({...f,role:e.target.value}))}>
            <option value="campus_marketing_head">Campus Marketing Head</option>
          </Select></Field>
          <Field label="Campus"><Select value={form.campus_id} onChange={e => setForm(f=>({...f,campus_id:e.target.value}))}>
            <option value="">Select campus</option>
            {campuses.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </Select></Field>
          <p style={{ fontSize: 12, color: BRAND.silver, marginBottom: 12 }}>The default password will be shown after creating the user — they'll be asked to change it on first login.</p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <Btn variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Btn>
            <Btn type="submit">Create User</Btn>
          </div>
        </form>
      </Modal>
    </Layout>
  );
}

// ── REPORTS ───────────────────────────────────────────────────
export function Reports() {
  const [period, setPeriod] = useState('monthly');
  const [data, setData]     = useState(null);
  const [loading, setLoading] = useState(false);

  async function generate() {
    setLoading(true);
    try { const r = await api.get(`/admin/reports?module=marketing&period=${period}`); setData(r.data); }
    catch { toast.error('Failed to load.'); }
    finally { setLoading(false); }
  }

  function buildSections() {
    return [
      {
        title: `Funnel Summary — ${period}`,
        stats: (data.data?.funnel || []).map(f => ({ label: f.computed_stage?.replace(/_/g, ' '), value: f.count })),
      },
      {
        title: 'Campaign Summary',
        columns: ['Campaign', 'Type', 'Budget', 'Spent', 'Leads', 'Conversions'],
        rows: (data.data?.campaigns || []).map(c => [
          c.name, c.type,
          `TZS ${parseInt(c.budget || 0).toLocaleString()}`,
          `TZS ${parseInt(c.spent || 0).toLocaleString()}`,
          c.leads_generated, c.conversions,
        ]),
      },
    ];
  }

  async function handleExport(format) {
    if (!data) return;
    const heading = `Marketing Report — ${period}`;
    const sections = buildSections();
    const { exportReportPDF, exportReportExcel, exportReportWord } = await import('../../utils/reportExport');
    if (format === 'pdf') exportReportPDF(`marketing-report-${period}.pdf`, heading, sections);
    else if (format === 'excel') exportReportExcel(`marketing-report-${period}.xlsx`, heading, sections);
    else if (format === 'word') exportReportWord(`marketing-report-${period}.docx`, heading, sections);
  }

  return (
    <Layout module="marketing">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: BRAND.black }}>Reports</h1>
        <div style={{ display: 'flex', gap: 10 }}>
          <PeriodToggle value={period} onChange={setPeriod}/>
          <Btn onClick={generate} disabled={loading}>{loading ? 'Loading…' : 'Generate'}</Btn>
          {data && <ExportMenu onExport={handleExport} />}
        </div>
      </div>
      {data ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <div style={{ background: 'white', borderRadius: 12, padding: 20, boxShadow: '0 1px 4px rgba(0,0,0,0.07)' }}>
            <h3 style={{ marginTop: 0 }}>Funnel Summary — {period}</h3>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {(data.data?.funnel || []).map(f => (
                <div key={f.computed_stage} style={{ background: `${BRAND.silver}0D`, borderRadius: 8, padding: '10px 16px', textAlign: 'center', minWidth: 100 }}>
                  <div style={{ fontSize: 22, fontWeight: 700, color: BRAND.black }}>{f.count}</div>
                  <div style={{ fontSize: 11, color: BRAND.silver, textTransform: 'capitalize' }}>{f.computed_stage?.replace(/_/g,' ')}</div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ background: 'white', borderRadius: 12, padding: 20, boxShadow: '0 1px 4px rgba(0,0,0,0.07)' }}>
            <h3 style={{ marginTop: 0 }}>Campaign Summary</h3>
            <Table cols={[
              { key: 'name', label: 'Campaign' },
              { key: 'type', label: 'Type' },
              { key: 'budget', label: 'Budget', render: r => `TZS ${parseInt(r.budget||0).toLocaleString()}` },
              { key: 'spent', label: 'Spent', render: r => `TZS ${parseInt(r.spent||0).toLocaleString()}` },
              { key: 'leads_generated', label: 'Leads' },
              { key: 'conversions', label: 'Conversions' },
            ]} rows={data.data?.campaigns || []} keyFn={r=>r.name}/>
          </div>
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: 80, color: BRAND.silver }}>
          <BarChart2 size={48} style={{ opacity: 0.3, marginBottom: 12 }}/>
          <div>Select a period and click Generate to load the report.</div>
        </div>
      )}
    </Layout>
  );
}

// ── PROFILE ───────────────────────────────────────────────────
export function MarketingProfile() { return <Layout module="marketing"><ProfileBase module="marketing"/></Layout>; }

export default Analytics;
