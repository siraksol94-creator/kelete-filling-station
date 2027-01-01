// Audit Log viewer — read-only window on audit_log for the current DB.
// Admin-only (backend gates via adminOnly middleware). Shows the rows the
// 53 SQL triggers already write plus any HTTP-layer entries written from
// services/audit.js: who, when, what action, which table/record, and the
// before/after snapshots when the trigger captured them.
//
// Filters: date range, action prefix, table, actor, source. Paging uses
// the backend's cursor (before_id), Load more appends instead of swapping.
import React, { useEffect, useMemo, useState } from 'react';
import { FiRefreshCw, FiDownload, FiChevronDown, FiChevronRight, FiFilter } from 'react-icons/fi';
import { getAuditLog } from '../services/api';

const SOURCES = ['', 'http', 'trigger', 'service', 'system'];
const PAGE = 100;

const fmtWhen = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString();
};

const shorten = (s, n = 80) => {
  if (!s) return '';
  return String(s).length > n ? String(s).slice(0, n) + '…' : String(s);
};

const AuditLog = () => {
  const [rows, setRows]       = useState([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr]         = useState('');
  const [note, setNote]       = useState('');
  const [nextBefore, setNextBefore] = useState(null);
  const [expanded, setExpanded] = useState(new Set());

  // Filters
  const [from, setFrom]           = useState('');
  const [to, setTo]               = useState('');
  const [action, setAction]       = useState('');
  const [table, setTable]         = useState('');
  const [actorUserId, setActorId] = useState('');
  const [source, setSource]       = useState('');

  const params = useMemo(() => {
    const p = { limit: PAGE };
    if (from)        p.from = from;
    if (to)          p.to = to;
    if (action)      p.action = action;
    if (table)       p.table = table;
    if (actorUserId) p.actor_user_id = actorUserId;
    if (source)      p.source = source;
    return p;
  }, [from, to, action, table, actorUserId, source]);

  const load = async (append = false) => {
    setLoading(true);
    setErr('');
    try {
      const q = { ...params };
      if (append && nextBefore) q.before_id = nextBefore;
      const { data } = await getAuditLog(q);
      const got = data.rows || [];
      setNote(data.note || '');
      setRows(append ? [...rows, ...got] : got);
      setNextBefore(data.next_before_id || null);
    } catch (e) {
      setErr(e?.response?.data?.error || e.message || 'Load failed');
    }
    setLoading(false);
  };

  useEffect(() => { load(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const applyFilters = (e) => {
    e && e.preventDefault();
    setExpanded(new Set());
    setNextBefore(null);
    load(false);
  };

  const clearFilters = () => {
    setFrom(''); setTo(''); setAction(''); setTable(''); setActorId(''); setSource('');
    setExpanded(new Set());
    setNextBefore(null);
    setTimeout(() => load(false), 0);
  };

  const toggle = (id) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id); else next.add(id);
    setExpanded(next);
  };

  const exportCsv = () => {
    if (!rows.length) return;
    const headers = ['id','occurred_at','source','action','entity_table','entity_id','actor_email','actor_role','ip','method','path','status_code','duration_ms'];
    const esc = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [headers.join(',')];
    for (const r of rows) lines.push(headers.map(h => esc(r[h])).join(','));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url; a.download = `audit-log-${stamp}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ padding: '18px 22px', maxWidth: 1400, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Audit Log</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => load(false)} disabled={loading}
            style={btnGhost}><FiRefreshCw size={14} /> Refresh</button>
          <button type="button" onClick={exportCsv} disabled={!rows.length}
            style={btnGhost}><FiDownload size={14} /> Export CSV</button>
        </div>
      </div>

      <div style={{ color: '#64748b', fontSize: 12.5, marginBottom: 12 }}>
        Every change the database triggers captured plus everything the
        HTTP layer recorded: user, action, entity, before / after. Rows are
        immutable — they cannot be updated or deleted.
      </div>

      <form onSubmit={applyFilters} style={filterCard}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
          <FiFilter size={12} /> Filters
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
          <label style={lbl}>From
            <input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} style={inp} />
          </label>
          <label style={lbl}>To
            <input type="datetime-local" value={to} onChange={e => setTo(e.target.value)} style={inp} />
          </label>
          <label style={lbl}>Action (prefix)
            <input type="text" value={action} onChange={e => setAction(e.target.value)} placeholder="e.g. order.create" style={inp} />
          </label>
          <label style={lbl}>Table
            <input type="text" value={table} onChange={e => setTable(e.target.value)} placeholder="e.g. orders" style={inp} />
          </label>
          <label style={lbl}>Actor user id
            <input type="number" value={actorUserId} onChange={e => setActorId(e.target.value)} placeholder="e.g. 3" style={inp} />
          </label>
          <label style={lbl}>Source
            <select value={source} onChange={e => setSource(e.target.value)} style={inp}>
              {SOURCES.map(s => <option key={s} value={s}>{s || 'Any'}</option>)}
            </select>
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button type="submit" disabled={loading} style={btnPrimary}>Apply</button>
          <button type="button" onClick={clearFilters} style={btnGhost}>Clear</button>
        </div>
      </form>

      {err && <div style={errBox}>{err}</div>}
      {note && <div style={infoBox}>{note}</div>}

      <div style={tableWrap}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#f1f5f9', color: '#334155', textAlign: 'left' }}>
              <th style={th}></th>
              <th style={th}>When</th>
              <th style={th}>Source</th>
              <th style={th}>Action</th>
              <th style={th}>Table</th>
              <th style={th}>Entity</th>
              <th style={th}>Actor</th>
              <th style={th}>Path</th>
              <th style={th}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading && (
              <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>No audit entries.</td></tr>
            )}
            {rows.map(r => {
              const open = expanded.has(r.id);
              return (
                <React.Fragment key={r.id}>
                  <tr style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td style={td}>
                      <button type="button" onClick={() => toggle(r.id)} title={open ? 'Hide' : 'Show details'}
                        style={expandBtn}>
                        {open ? <FiChevronDown size={14} /> : <FiChevronRight size={14} />}
                      </button>
                    </td>
                    <td style={td}>{fmtWhen(r.occurred_at)}</td>
                    <td style={td}><span style={sourcePill(r.source)}>{r.source || '—'}</span></td>
                    <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{r.action || '—'}</td>
                    <td style={td}>{r.entity_table || '—'}</td>
                    <td style={td}>{r.entity_id || r.entity_sync_id || '—'}</td>
                    <td style={td}>{r.actor_email || r.actor_name || (r.actor_user_id != null ? `user#${r.actor_user_id}` : '—')}</td>
                    <td style={{ ...td, color: '#64748b' }}>{r.method ? `${r.method} ${shorten(r.path, 40)}` : '—'}</td>
                    <td style={td}>{r.status_code || '—'}</td>
                  </tr>
                  {open && (
                    <tr style={{ background: '#f8fafc' }}>
                      <td></td>
                      <td colSpan={8} style={{ padding: '10px 14px' }}>
                        <KvRow label="Actor" value={`${r.actor_email || ''} (${r.actor_role || ''}) · user#${r.actor_user_id ?? '—'}`} />
                        <KvRow label="IP" value={`${r.ip || '—'}${r.forwarded_for ? ' (via ' + r.forwarded_for + ')' : ''}`} />
                        {r.duration_ms != null && <KvRow label="Duration" value={`${r.duration_ms} ms`} />}
                        {r.tenant_id && <KvRow label="Tenant" value={r.tenant_id} />}
                        {r.before_json && <JsonBlock label="Before" body={r.before_json} />}
                        {r.after_json && <JsonBlock label="After" body={r.after_json} />}
                        {r.details_json && <JsonBlock label="Details" body={r.details_json} />}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
        <div style={{ color: '#64748b', fontSize: 12 }}>{rows.length} rows shown</div>
        {nextBefore && (
          <button type="button" onClick={() => load(true)} disabled={loading} style={btnPrimary}>
            {loading ? 'Loading…' : 'Load more'}
          </button>
        )}
      </div>
    </div>
  );
};

const KvRow = ({ label, value }) => (
  <div style={{ display: 'flex', gap: 10, fontSize: 12.5, padding: '2px 0' }}>
    <span style={{ color: '#64748b', fontWeight: 600, minWidth: 80 }}>{label}:</span>
    <span style={{ color: '#0f172a' }}>{value}</span>
  </div>
);

const JsonBlock = ({ label, body }) => {
  let pretty = body;
  try { pretty = JSON.stringify(JSON.parse(body), null, 2); } catch {}
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 }}>{label}</div>
      <pre style={{ background: '#0f172a', color: '#e2e8f0', padding: 10, borderRadius: 6, fontSize: 11.5, overflow: 'auto', margin: 0, maxHeight: 280 }}>{pretty}</pre>
    </div>
  );
};

const sourcePill = (src) => ({
  display: 'inline-block', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600,
  background: src === 'trigger' ? '#fef3c7' : src === 'http' ? '#dbeafe' : src === 'service' ? '#d1fae5' : '#e2e8f0',
  color: src === 'trigger' ? '#92400e' : src === 'http' ? '#1e40af' : src === 'service' ? '#065f46' : '#475569',
});

const filterCard = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14, marginBottom: 14 };
const lbl = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#475569' };
const inp = { padding: '8px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13, background: '#fff', outline: 'none' };
const btnPrimary = { padding: '8px 16px', borderRadius: 6, border: 'none', background: '#0f172a', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 };
const btnGhost   = { padding: '8px 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 };
const tableWrap  = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'auto', marginTop: 12 };
const th         = { padding: '10px 12px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 };
const td         = { padding: '10px 12px', verticalAlign: 'top' };
const expandBtn  = { padding: 4, background: 'transparent', border: 'none', cursor: 'pointer', color: '#64748b', display: 'inline-flex' };
const errBox     = { padding: '10px 14px', background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', borderRadius: 8, marginBottom: 12, fontSize: 13 };
const infoBox    = { padding: '10px 14px', background: '#fef3c7', color: '#92400e', border: '1px solid #fcd34d', borderRadius: 8, marginBottom: 12, fontSize: 13 };

export default AuditLog;
