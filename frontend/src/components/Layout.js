import React, { useState, useEffect, useRef } from 'react';
import pkg from '../../package.json';
const { version } = pkg;
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { SHOW_ZRA } from '../ux/zraSwitch';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useCurrency } from '../context/CurrencyContext';
import { isHqHost, getHqBranch, setHqBranch, getHqBranches, getSettingsPasscode, verifySettingsPasscode, getNotificationBadges, getIncomingNotice, getChatUnread, getExpenseRequests, cancelExpenseRequest, getHqExpensePendingCount, searchNotes, getCurrentShopShift } from '../services/api';
import SyncStatus from './SyncStatus';
import { getDiscountRequestsPendingCount } from '../services/api';
import { matchTokens } from '../utils/tokenSearch';
import keleteLogo from '../assets/kelete-logo.png';
import { isTerminal58 } from '../utils/receipt58';
import { FiGrid, FiShoppingCart, FiPackage, FiFileText, FiDollarSign, FiUsers, FiSettings,
         FiChevronDown, FiLogOut, FiSearch, FiBell, FiMenu, FiDownload, FiUpload, FiList,
         FiBook, FiCreditCard, FiClipboard, FiUser, FiUserPlus, FiSliders, FiGlobe, FiCloud, FiTool,
         FiCornerDownLeft, FiCornerUpLeft, FiTrendingUp, FiTrendingDown, FiAlertTriangle, FiCheckCircle, FiTag, FiRefreshCw, FiTruck, FiInbox, FiSend, FiDownloadCloud, FiHardDrive, FiLock, FiMessageSquare, FiActivity, FiClock, FiX } from 'react-icons/fi';
import ChangePasswordModal from './ChangePasswordModal';
// UX-6 — Find a screen, recently used screens, keyboard use of the menu.
import MenuFinder, { useMenuKeyboard } from '../ux/MenuFinder';
import { numericColumns } from '../ux/tableModel';
import { useSides } from '../ux/ScopeSwitch';
import { badgeKindFor, FUEL_PAGES } from '../ux/viewScope';
import { branchKind, hasForecourt, KIND_LABEL } from '../ux/branchType';
import { groupForPath, pushRecent, loadRecent, saveRecent } from '../ux/navModel';

// 2026-12-10 — HQ Route Selling hidden from Sales (no route sellers at Kelete).
const SHOW_ROUTE_SELLING = false;

const LANGUAGES = [
  { code: 'en', label: 'English', flag: '🇬🇧' },
  { code: 'am', label: 'Amharic', flag: '🇪🇹' },
  { code: 'ti', label: 'Tigrinya', flag: '🇪🇷' },
  { code: 'fr', label: 'French',  flag: '🇫🇷' },
  { code: 'ar', label: 'Arabic',  flag: '🇸🇦' },
  { code: 'sw', label: 'Swahili', flag: '🇰🇪' },
];

const Layout = () => {
  const { user, logout, hasPageAccess, isAllAccess } = useAuth();
  const [showChangePassword, setShowChangePassword] = useState(false);

  // POS-only: user has POS access but no broader management page access
  const isPOSOnly = user && !isAllAccess() &&
    hasPageAccess('POS') &&
    !hasPageAccess('Items', 'GRN', 'SIV', 'StockAdjustment', 'StockCount', 'Inventory',
      'CashReceipt', 'PaymentVoucher', 'CashBook', 'FxRates', 'AccountPayables', 'AccountReceivables', 'ProfitReport',
      'Suppliers', 'Customers', 'Sales', 'Reports');
  const { language, changeLanguage, t } = useLanguage();
  // 3-station gate — only kassumbalesa1 sees the Cashier sidebar entry.
  const { workflowMode, legacyProcurementEnabled, currencyMode, businessType, zraShown } = useCurrency();
  // Business Type gates whole sidebar groups so one Kelete install can serve
  // a filling station AND a grocery depot. 'fuel' → Fuel Station group on,
  // Sales + Store hidden. 'grocery' → the opposite. Accounting, Suppliers &
  // Customers, Settings stay in both. Set in Settings → System Settings.
  // v1.7.0: triple-currency mode 'USD+FRA+K' also counts as "dual/multi
  // currency" for sidebar gating — same Currency Rates page handles both.
  const isDualCurrency = currencyMode === 'USD+FRA' || currencyMode === 'USD+FRA+K';
  // HQ branch selector — only when the React app is served from the bare
  // keletezm.com host. On real per-branch subdomains hq=false and the
  // dropdown stays hidden (the host already pins the tenant).
  const hq = isHqHost();
  // 2026-11-28 — one branch kind (ux/branchType.js): a fuel station has the
  // forecourt AND its shop; a shop has no fuel menu; head office never has fuel.
  // Sales and Store keep their own HQ / branch rules item by item, as before.
  const kind = branchKind({ hq, businessType });
  // The Fuel Station menu needs a fuel station AND a right on one of its pages
  // (Administrators have them all). A shop cashier never sees it.
  const isFuelMode = hasForecourt(kind) && (isAllAccess() || hasPageAccess(...FUEL_PAGES));
  // The label under the business name: where this person works (a shop
  // cashier at a fuel station reads "Shop").
  const sides = useSides();
  const badgeKind = badgeKindFor(kind, sides);
  // v1.3.2 — branches are pure POS / receive points. Several sidebar
  // entries (procurement, supplier mgmt, supplier AP, equity / loans /
  // shareholders, etc.) are HQ-only. When `branchOnly` is true we hide
  // them from the sidebar regardless of permission so branch staff can't
  // stumble into the legacy single-tenant flows. HQ admins still see
  // everything because hq=true sets branchOnly=false. Direct URL access
  // is not blocked here — perms already gate routes; this just keeps the
  // nav focused on what branches actually do.
  const branchOnly = !hq;
  // v1.3.9 — legacy GRN + Suppliers + AP entries are shown at HQ always,
  // or on a branch only when the operator flipped the per-branch toggle
  // in System Settings (used to seed openings at launch). Must be declared
  // AFTER branchOnly — referencing it earlier was the v1.3.9 TDZ crash
  // that blanked Layout.js for every branch.
  const showLegacyProcurement = !branchOnly || legacyProcurementEnabled;
  // v1.13.29 — hqBranches + switchHqBranch removed with the "Pick a branch"
  // dropdown. currentHqBranch stays: existing HQ users who previously
  // clicked into a branch have that slug persisted in localStorage, and
  // the badge poller below still respects it. To operate against a
  // different branch, visit its subdomain directly.
  const currentHqBranch = getHqBranch();
  // 2026-12-09 — "View a branch": HQ picks a branch and every screen shows
  // that branch's books (services/api.js sends X-Branch); a coloured bar says
  // so, with Back to HQ. The list comes from /api/hq/branches.
  const [hqBranchList, setHqBranchList] = useState([]);
  useEffect(() => {
    if (!hq) return undefined;
    let live = true;
    getHqBranches().then(r => { if (live) setHqBranchList(Array.isArray(r.data) ? r.data : (r.data?.branches || [])); }).catch(() => {});
    return () => { live = false; };
  }, [hq]);
  // 2027-01-01 — current open shop shift for the signed-in user, shown as a
  // global banner so the cashier always sees which shift they're ringing
  // into. `location` is declared further down in this function, so the
  // effect that depends on pathname lives below (search "shopShift effect").
  const [shopShift, setShopShift] = useState(null);
  const viewedBranch = hq && currentHqBranch ? (hqBranchList.find(b => b.slug === currentHqBranch) || { slug: currentHqBranch, name: currentHqBranch }) : null;
  // 2026-12-26 — on a branch host, wipe any stale hq.branch key left over
  // from a previous impersonation visit so it doesn't bleed into axios
  // headers (ports feedback from Red Sea: project_redsea_hq_branch_stuck_localstorage.md).
  useEffect(() => {
    if (hq) return;
    try { if (localStorage.getItem('hq.branch')) localStorage.removeItem('hq.branch'); } catch (_) {}
  }, [hq]);
  const viewBranch = (slug) => {
    // 2026-12-26 — switched from X-Branch impersonation (which left the HQ
    // bundle loaded, so HQ figures kept leaking into branch tiles) to a real
    // cross-subdomain navigation. The branch serves its own frontend+backend,
    // so there's no way for HQ data to show through. HQ JWT rides in the URL
    // hash (never seen server-side) and the branch exchanges it at /api/auth/handoff.
    if (!slug) {
      setHqBranch('');
      try {
        const host = window.location.hostname;
        const parts = host.split('.');
        const bareHost = parts.length > 2 ? parts.slice(1).join('.') : host;
        if (bareHost && bareHost !== host) {
          window.location.href = `https://${bareHost}/hq/overview`;
          return;
        }
      } catch (_) { /* fall through */ }
      window.location.assign('/hq/overview');
      return;
    }
    const token = localStorage.getItem('token');
    if (!token) {
      try {
        const base = window.location.hostname.replace(/^www\./, '');
        window.location.href = `https://${slug}.${base}/login`;
      } catch (_) { window.location.reload(); }
      return;
    }
    try {
      const base = window.location.hostname.replace(/^www\./, '');
      window.location.href = `https://${slug}.${base}/#authtoken=${encodeURIComponent(token)}`;
    } catch (_) {
      // Fall back to impersonation (Electron windows without cross-subdomain nav).
      setHqBranch(slug);
      window.location.href = '/dashboard';
    }
  };
  // Sidebar badge counts for the current branch (Cashier / Dispatch
  // pending + Incoming Stock from HQ + Incoming Inter-Branch Transfers).
  // Derives slug the same way StockTransfers / IncomingStock do: HQ
  // X-Branch when on bare keletezm.com, else host's first subdomain.
  const [badges, setBadges] = useState({ cashier_pending: 0, dispatch_pending: 0, incoming_stock: 0, incoming_transfers: 0, fuel_deliveries_pending: 0, hq_pending_grn: 0, hq_pending_damages: 0, hq_pending_variances: 0 });
  useEffect(() => {
    let cancelled = false;
    const slug = hq ? (currentHqBranch || '') : (typeof window !== 'undefined' ? window.location.hostname.split('.')[0] : '');
    // 2026-09-19 — HQ normally has NO branch picked, which made slug empty and
    // abandoned this fetch before it asked. So hq_pending_grn and
    // hq_pending_damages sat at 0 forever and their badges never drew — the
    // Generate GRN badge had never once been seen. The server returns the HQ
    // counts whatever the slug is (it says so); only the asking was missing.
    if (!user || (!slug && !hq)) return undefined;
    const tick = async () => {
      try {
        const r = await getNotificationBadges(slug);
        if (cancelled) return;
        const next = r.data || badges;
        setBadges(next);
      } catch (_) { /* keep last value on transient errors */ }
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => { cancelled = true; clearInterval(id); };
  // eslint-disable-next-line
  }, [hq, currentHqBranch, user?.id]);

  // 2026-09-15 — incoming stock / inter-branch transfer notice (depots only).
  // Every 10s: what is waiting to be received. Anything not yet announced —
  // including what is already waiting when the app opens — brings up the big
  // dark notice. While the cashier is mid-sale (POS reports it through
  // window.__rsPosBusy) the big notice waits and the small corner card shows
  // instead. "Later" closes the big notice and leaves the corner card up until
  // everything is received; its × hides it until the next arrival or app open.
  const [incoming, setIncoming] = useState({ stock: [], transfers: [], grns: [], damages: [], variances: [], fuel: [] });
  const [noticePhase, setNoticePhase] = useState('none'); // 'none' | 'big' | 'later'
  const [cornerClosed, setCornerClosed] = useState(false);
  const [posBusy, setPosBusy] = useState(() => !!window.__rsPosBusy);
  const incomingSeenRef = useRef(new Set());
  useEffect(() => {
    const onBusy = () => setPosBusy(!!window.__rsPosBusy);
    window.addEventListener('pos:busy', onBusy);
    return () => window.removeEventListener('pos:busy', onBusy);
  }, []);

  // 2026-09-18 — register this phone with Firebase once someone is logged in,
  // so the backend can wake it even with the app closed. Does nothing in a
  // browser: the plugin only exists inside the APK. Tapping a notification
  // lands on the page it is about.
  useEffect(() => {
    if (!user) return;
    import('../utils/pushNotifications')
      .then(m => m.initPushNotifications((data) => {
        const path = m.pathForPush(data);
        if (path) navigate(path);
      }))
      .catch(() => {});
  // eslint-disable-next-line
  }, [user?.id]);

  // 2026-09-18 — the corner card sits bottom-right, which on POS is exactly
  // where Pay is, so the cashier can drag it out of the way. Where they put it
  // is kept per till (localStorage), not per user: it is about that screen.
  // null = the default bottom-right corner.
  const CARD_POS_KEY = 'rs.incomingCard.pos';
  const [cardPos, setCardPos] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(CARD_POS_KEY) || 'null');
      return raw && Number.isFinite(raw.x) && Number.isFinite(raw.y) ? raw : null;
    } catch (_) { return null; }
  });
  const cardRef = useRef(null);
  const dragRef = useRef(null);      // the drag in progress
  const movedRef = useRef(false);    // was this a drag, or just a tap?
  const lastPosRef = useRef(null);   // where it ended up, for saving

  // Keep it on screen: a card parked at the right edge of a wide monitor must
  // not end up off-screen on a laptop, and the same after a window resize.
  const clampToScreen = (p) => {
    const box = cardRef.current?.getBoundingClientRect();
    const w = box?.width || 330;
    const h = box?.height || 80;
    return {
      x: Math.min(Math.max(8, p.x), Math.max(8, window.innerWidth - w - 8)),
      y: Math.min(Math.max(8, p.y), Math.max(8, window.innerHeight - h - 8)),
    };
  };
  useEffect(() => {
    if (!cardPos) return undefined;
    const onResize = () => setCardPos((p) => (p ? clampToScreen(p) : p));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  // eslint-disable-next-line
  }, [cardPos]);

  const startCardDrag = (e) => {
    // The × and the buttons inside keep their own jobs.
    if (e.target.closest('button')) return;
    const box = cardRef.current?.getBoundingClientRect();
    if (!box) return;
    movedRef.current = false;
    dragRef.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
  };
  const onCardDrag = (e) => {
    if (!dragRef.current) return;
    const next = clampToScreen({ x: e.clientX - dragRef.current.dx, y: e.clientY - dragRef.current.dy });
    // A few pixels of wobble while tapping is not a drag.
    if (!movedRef.current) {
      const box = cardRef.current.getBoundingClientRect();
      if (Math.abs(next.x - box.left) + Math.abs(next.y - box.top) < 4) return;
      movedRef.current = true;
    }
    lastPosRef.current = next;     // what to save — state lands a render later
    setCardPos(next);
  };
  const endCardDrag = (e) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
    if (movedRef.current && lastPosRef.current) {
      try { localStorage.setItem(CARD_POS_KEY, JSON.stringify(lastPosRef.current)); } catch (_) {}
    }
  };
  useEffect(() => {
    const slug = typeof window !== 'undefined' ? window.location.hostname.split('.')[0] : '';
    // 2026-09-19 — HQ gets the same notice for the opposite direction: a depot
    // has confirmed a delivery and it is waiting in Generate GRN. Until that
    // is done there is no GRN and no payable, so the supplier's invoice has
    // nothing to match against. HQ was skipped here entirely before.
    if (!user || (!hq && !slug)) return undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await getIncomingNotice(hq ? 'hq' : slug);
        if (cancelled) return;
        const stock = Array.isArray(r.data?.stock) ? r.data.stock : [];
        const transfers = Array.isArray(r.data?.transfers) ? r.data.transfers : [];
        const grns = Array.isArray(r.data?.grns) ? r.data.grns : [];
        const damages = Array.isArray(r.data?.damages) ? r.data.damages : [];
        const variances = Array.isArray(r.data?.variances) ? r.data.variances : [];
        const fuel = Array.isArray(r.data?.fuel) ? r.data.fuel : [];
        setIncoming({ stock, transfers, grns, damages, variances, fuel });
        if (!hq) {
          setBadges((b) => ({
            ...b,
            incoming_stock: stock.reduce((s, p) => s + (Number(p.lines) || 0), 0),
            incoming_transfers: transfers.length,
            fuel_deliveries_pending: fuel.reduce((s, p) => s + (Number(p.lines) || 0), 0),
          }));
        }
        const keys = [
          ...stock.map((p) => `p${p.id}`),
          ...transfers.map((t) => `t${t.id}`),
          ...grns.map((g) => `g${g.id}-${g.slug}`),
          ...damages.map((d) => `d${d.slug}-${d.id}`),
          ...variances.map((v) => `v${v.transfer_sync_id}`),
          ...fuel.map((p) => `f${p.id}`),
        ];
        if (!keys.length) { setNoticePhase('none'); incomingSeenRef.current = new Set(); return; }
        const fresh = keys.filter((k) => !incomingSeenRef.current.has(k));
        incomingSeenRef.current = new Set(keys);
        if (!fresh.length) return;
        setNoticePhase('big');
        setCornerClosed(false);
        playChatSound();
        if (document.hidden && 'Notification' in window && window.Notification.permission === 'granted') {
          try {
            const body = [
              stock.length && `${stock.length} delivery(ies) from HQ`,
              transfers.length && `${transfers.length} transfer(s)`,
              fuel.length && `${fuel.length} fuel delivery(ies) to receive`,
              grns.length && `${grns.length} delivery(ies) to turn into a GRN`,
              damages.length && `${damages.length} damage(s) waiting`,
              variances.length && `${variances.length} transfer variance(s)`,
            ].filter(Boolean).join(' · ');
            const note = new window.Notification(
              hq ? 'HQ actions waiting' : 'Stock waiting to be received',
              { body, tag: 'incoming-stock' });
            note.onclick = () => { window.focus(); note.close(); };
          } catch (_) { /* notifications unavailable here */ }
        }
      } catch (_) { /* keep the last list on transient errors */ }
    };
    tick();
    const id = setInterval(tick, 10_000);
    window.addEventListener('stock:refresh', tick);
    return () => { cancelled = true; clearInterval(id); window.removeEventListener('stock:refresh', tick); };
  // eslint-disable-next-line
  }, [hq, user?.id]);

  // 2026-09-18 — an expense over this depot's daily limit, waiting for HQ.
  // Depots see a red card while it waits, green once HQ approves (tap it to
  // save the voucher, already filled in) and the reason if it is rejected.
  // HQ sees how many are waiting beside Payment Voucher in the sidebar.
  const [expenseReq, setExpenseReq] = useState(null);
  const [hqExpensePending, setHqExpensePending] = useState(0);
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        if (hq) {
          const r = await getHqExpensePendingCount();
          if (!cancelled) setHqExpensePending(Number(r.data?.count) || 0);
        } else {
          const r = await getExpenseRequests({ status: 'open' });
          if (cancelled) return;
          const rows = Array.isArray(r.data?.rows) ? r.data.rows : [];
          setExpenseReq(rows.find(x => x.status === 'approved')
            || rows.find(x => x.status === 'pending')
            || rows.find(x => x.status === 'rejected')
            || null);
        }
      } catch (_) { /* keep the last state */ }
    };
    tick();
    const id = setInterval(tick, 20_000);
    window.addEventListener('pv:refresh', tick);
    return () => { cancelled = true; clearInterval(id); window.removeEventListener('pv:refresh', tick); };
  // eslint-disable-next-line
  }, [hq, user?.id]);

  // 2026-09-14 — Messages notifications. Every 12s: the unread count (sidebar
  // badge, top-bar bell, "(3)" in the tab title) and the newest unread message.
  // A NEW one pops a pop-up with a short sound — except on the Messages page,
  // which shows it already — and, while the tab is in the background, a
  // computer notification if the user allowed them. Refreshes at once when the
  // Messages page marks a conversation read.
  const [chatUnread, setChatUnread] = useState(0);
  const [chatAvailable, setChatAvailable] = useState(true);
  const [chatToast, setChatToast] = useState(null);
  const chatSeenRef = useRef(null); // newest message already announced; null until the first check
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    const baseTitle = document.title.replace(/^\(\d+\+?\)\s*/, '');
    const openConversation = (id) => {
      window.history.pushState({}, '', `/messages?c=${id}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
    const tick = async () => {
      try {
        const r = await getChatUnread();
        if (cancelled) return;
        const total = Number(r.data?.total) || 0;
        const latest = r.data?.latest || null;
        setChatUnread(total);
        document.title = total ? `(${total > 99 ? '99+' : total}) ${baseTitle}` : baseTitle;
        // The first check only records where we are: messages already waiting
        // when the app opens are shown by the badge, not announced one by one.
        const isNew = !!latest && chatSeenRef.current !== null && latest.id > chatSeenRef.current;
        chatSeenRef.current = Math.max(chatSeenRef.current || 0, latest?.id || 0);
        if (!isNew) return;
        if (window.location.pathname !== '/messages') {
          setChatToast(latest);
          playChatSound();
        }
        if (document.hidden && 'Notification' in window && window.Notification.permission === 'granted') {
          try {
            const n = new window.Notification(`${latest.from} · ${latest.group || latest.place}`, {
              body: latest.preview, tag: `chat-${latest.conversation_id}`,
            });
            n.onclick = () => { window.focus(); openConversation(latest.conversation_id); n.close(); };
          } catch (_) { /* notifications unavailable here */ }
        }
      } catch (e) {
        // 2026-12-09 — a till running on its own has no chat on its server: hide
        // Messages and stop asking every 12 seconds.
        if (e?.response?.status === 404 && !cancelled) { setChatAvailable(false); cancelled = true; clearInterval(id); }
      }
    };
    tick();
    const id = setInterval(tick, 12_000);
    window.addEventListener('chat:refresh', tick);
    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener('chat:refresh', tick);
      document.title = baseTitle;
    };
  // eslint-disable-next-line
  }, [user?.id]);
  useEffect(() => {
    if (!chatToast) return undefined;
    const id = setTimeout(() => setChatToast(null), 7000);
    return () => clearTimeout(id);
  }, [chatToast]);

  const navigate = useNavigate();
  const location = useLocation();
  // shopShift effect — refetch current shift whenever the route changes so
  // an Open/Close/Save on Cash Report reflects immediately on the banner.
  // 2027-01-01 — shop-only: skip the fetch on fuel tenants, no shop shifts
  // there to surface. Also listens for kelete:shop-shift-changed so a
  // save-on-same-page (which auto-closes the shift) updates the banner
  // without waiting for a route change.
  useEffect(() => {
    if (hq || businessType !== 'grocery') return undefined;
    let live = true;
    const refetch = () => {
      getCurrentShopShift()
        .then(r => { if (live) setShopShift(r.data?.shift || null); })
        .catch(() => { if (live) setShopShift(null); });
    };
    refetch();
    window.addEventListener('kelete:shop-shift-changed', refetch);
    return () => {
      live = false;
      window.removeEventListener('kelete:shop-shift-changed', refetch);
    };
  }, [hq, businessType, location.pathname]);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false);
  // Bumped by the header Refresh button to remount the current route (via
  // <Outlet key={refreshKey} />) so its useEffects re-run and the page
  // re-fetches data. Same pattern as Butchery POS — avoids window.location
  // .reload() which would log the user out and break deep paths on Electron.
  const [refreshKey, setRefreshKey] = useState(0);
  // Pending discount-request count drives the red badge on the Approvals
  // sidebar entry. Admin-only — non-admins never poll this endpoint.
  const [pendingDiscountCount, setPendingDiscountCount] = useState(0);
  // v1.8.37 — in-app passcode modal to gate System Settings + Cloud Sync.
  // Replaces window.prompt() which Electron silently blocks (no dialog
  // shown, click did nothing). State carries the navigation target +
  // entered value + last error.
  const [passcodeGate, setPasscodeGate] = useState(null); // { path, label, value, error }
  // 2026-12-09 — the passcode is set by an Administrator in System Settings
  // and checked by the server (services/settingsPasscode.js); the fixed
  // 108120 is gone. With none set, the screen opens straight away.
  const openPasscodeGate = async (path, label) => {
    try {
      const r = await getSettingsPasscode();
      if (!r.data?.isSet) { navigate(path); return; }
    } catch (_) { /* ask anyway */ }
    setPasscodeGate({ path, label, value: '', error: '' });
  };
  const submitPasscode = async () => {
    if (!passcodeGate) return;
    try {
      await verifySettingsPasscode(passcodeGate.value);
    } catch (e) {
      setPasscodeGate(prev => ({ ...prev, error: e.response?.data?.error || 'Could not check the passcode.', value: '' }));
      return;
    }
    const path = passcodeGate.path;
    setPasscodeGate(null);
    navigate(path);
  };
  useEffect(() => {
    if (user?.role !== 'Administrator') return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await getDiscountRequestsPendingCount();
        if (!cancelled) setPendingDiscountCount(res.data?.count || 0);
      } catch (_) { /* keep last value on transient failure */ }
    };
    tick();
    const id = setInterval(tick, 10000);
    return () => { cancelled = true; clearInterval(id); };
  }, [user?.role]);

  const isPhoneViewport = () => typeof window !== 'undefined' && window.innerWidth <= 768;

  // Auto-close mobile sidebar on route change.
  useEffect(() => { setMobileOpen(false); }, [location.pathname]);

  // Auto-label <td> cells so the mobile card layout can show
  // "Date: May 20, 2026" etc. without every page hand-annotating each cell.
  // A MutationObserver watches for new tables (page navigations, filter changes)
  // and labels each cell from its column header. Manual data-label attrs win.
  useEffect(() => {
    const labelTables = () => {
      // 2026-09-12 — table.phone-cards too: the phone-only card layout.
      // 2026-09-13 — and table.purchase-lines, the New HQ Purchase item lines.
      document.querySelectorAll('table.data-table, table.phone-cards, table.purchase-lines, .modal table').forEach(table => {
        // 2026-09-12 — sortable headers carry a ▲/▼ glyph; it is not part of
        // the column's name, so it stays out of the card label.
        const headers = Array.from(table.querySelectorAll('thead > tr > th'))
          .map(th => th.textContent.replace(/[▲▼↑↓⇅]/g, '').trim());
        if (headers.length === 0) return;
        table.querySelectorAll('tbody > tr').forEach(tr => {
          let i = 0;
          for (const td of tr.children) {
            if (td.tagName === 'TD' && !td.hasAttribute('data-label') && headers[i]) {
              td.setAttribute('data-label', headers[i]);
            }
            i++;
          }
        });
        // 2026-12-07 — uniform tables: number and money columns are right
        // aligned on every screen (ux/tableModel.js). Rows with one cell
        // spanning the table (details, empty notes) are left out.
        if (table.classList.contains('data-table')) {
          const bodyRows = Array.from(table.querySelectorAll('tbody > tr')).filter(tr => tr.children.length === headers.length);
          const nums = new Set(numericColumns(bodyRows.map(tr => Array.from(tr.children).map(td => td.innerText || td.textContent || ''))));
          const mark = (el, i) => { if (!el) return; if (nums.has(i)) { if (!el.hasAttribute('data-k-num')) el.setAttribute('data-k-num', ''); } else if (el.hasAttribute('data-k-num')) el.removeAttribute('data-k-num'); };
          Array.from(table.querySelectorAll('thead > tr > th')).forEach((th, i) => mark(th, i));
          bodyRows.forEach(tr => Array.from(tr.children).forEach((td, i) => mark(td, i)));
          Array.from(table.querySelectorAll('tfoot > tr')).forEach(tr => { if (tr.children.length === headers.length) Array.from(tr.children).forEach((td, i) => mark(td, i)); });
        }
      });
    };
    labelTables();
    const obs = new MutationObserver(() => labelTables());
    obs.observe(document.body, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);

  const handleLangSelect = (code) => {
    changeLanguage(code);
    setShowLangMenu(false);
  };

  const currentLang = LANGUAGES.find(l => l.code === language) || LANGUAGES[0];
  const langRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (langRef.current && !langRef.current.contains(e.target)) setShowLangMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const getActiveGroup = (pathname) => {
    if (pathname.startsWith('/pos')) return 'pos';
    if (pathname.startsWith('/stock')) return 'stock';
    if (pathname.startsWith('/accounting')) return 'accounting';
    if (pathname.startsWith('/suppliers-customers')) return 'suppliersCustomers';
    if (pathname.startsWith('/settings')) return 'settings';
    if (pathname.startsWith('/fuel')) return 'fuel';
    return null;
  };

  const [openGroups, setOpenGroups] = useState(() => {
    const active = getActiveGroup(window.location.pathname);
    return { pos: active === 'pos', stock: active === 'stock', accounting: active === 'accounting', suppliersCustomers: active === 'suppliersCustomers', settings: active === 'settings', fuel: active === 'fuel' };
  });

  const toggleGroup = (group) => {
    setOpenGroups(prev => {
      const isOpen = prev[group];
      const allClosed = Object.keys(prev).reduce((acc, key) => ({ ...acc, [key]: false }), {});
      return { ...allClosed, [group]: !isOpen };
    });
  };

  // UX-6 — the menu follows the page: arriving anywhere (a link, a
  // dashboard card, the back button) opens that page's group and shows its
  // row. While "Find a screen" is searching, every group is open.
  const navRef = useRef(null);
  const [menuSearching, setMenuSearching] = useState(false);
  const groupsBeforeSearch = useRef(null);
  const onMenuSearching = (on) => {
    setMenuSearching(on);
    if (on) {
      setOpenGroups(prev => { groupsBeforeSearch.current = prev; return Object.keys(prev).reduce((a, k) => ({ ...a, [k]: true }), {}); });
    } else if (groupsBeforeSearch.current) {
      const g = groupForPath(location.pathname);
      setOpenGroups(prev => Object.keys(prev).reduce((a, k) => ({ ...a, [k]: g ? k === g : !!groupsBeforeSearch.current[k] }), {}));
      groupsBeforeSearch.current = null;
    }
  };
  useEffect(() => {
    const g = groupForPath(location.pathname);
    if (g && !menuSearching) setOpenGroups(prev => (prev[g] ? prev : Object.keys(prev).reduce((a, k) => ({ ...a, [k]: k === g }), {})));
    return undefined;
  }, [location.pathname]); // eslint-disable-line
  // Show the current page's row whenever the menu appears or the page changes.
  useEffect(() => {
    const id = setTimeout(() => {
      const act = navRef.current && navRef.current.querySelector('.nav-item.active');
      if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
    }, 260);
    return () => clearTimeout(id);
  }, [location.pathname, mobileOpen, collapsed]);

  // UX-6 — recently used screens: the menu rows this person opened (so only
  // screens they can see), newest first, kept on this device per user.
  const [recentScreens, setRecentScreens] = useState(() => loadRecent(window.localStorage, user && user.id));
  const pendingMenuClick = useRef(null);
  useEffect(() => { setRecentScreens(loadRecent(window.localStorage, user && user.id)); }, [user && user.id]); // eslint-disable-line
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return undefined;
    const onClick = (e) => {
      const item = e.target.closest && e.target.closest('.nav-item');
      const span = item && item.querySelector('span');
      if (item && span) pendingMenuClick.current = { label: span.textContent.trim(), at: Date.now(), from: window.location.pathname };
    };
    nav.addEventListener('click', onClick, true);
    return () => nav.removeEventListener('click', onClick, true);
  });
  useEffect(() => {
    const p = pendingMenuClick.current;
    pendingMenuClick.current = null;
    if (!p || Date.now() - p.at > 1500 || p.from === location.pathname) return;
    setRecentScreens(prev => { const next = pushRecent(prev, { path: location.pathname, label: p.label }); saveRecent(window.localStorage, user && user.id, next); return next; });
  }, [location.pathname]); // eslint-disable-line
  useMenuKeyboard(navRef, [collapsed, mobileOpen]);

  // Ctrl+K and the collapsed menu's search button open the menu first.
  useEffect(() => {
    const open = () => { if (isPhoneViewport()) setMobileOpen(true); else setCollapsed(false); };
    window.addEventListener('kelete:menu-open', open);
    return () => window.removeEventListener('kelete:menu-open', open);
  }, []);
  // Esc closes the phone menu.
  useEffect(() => {
    if (!mobileOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMobileOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);
  // From the collapsed icon menu: widen it and open that group.
  const openFromRail = (group) => {
    setCollapsed(false);
    setOpenGroups(prev => Object.keys(prev).reduce((a, k) => ({ ...a, [k]: k === group }), {}));
  };

  const isActive = (path) => location.pathname === path;
  const isGroupActive = (paths) => paths.some(p => location.pathname.startsWith(p));

  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  const dateStr = now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

  // Global search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (searchRef.current && !searchRef.current.contains(e.target)) setSearchOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // v1.10.8 — kill accidental value nudges on every <input type="number">.
  // Wheel: blur the input so scrolling scrolls the page instead of changing
  // the value. Arrow ↑/↓: swallow the keypress. Typing/paste/tab untouched.
  useEffect(() => {
    const stopWheel = (e) => {
      if (e.target && e.target.type === 'number' && document.activeElement === e.target) {
        e.target.blur();
      }
    };
    const stopArrows = (e) => {
      if (e.target && e.target.type === 'number' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
      }
    };
    document.addEventListener('wheel', stopWheel, { passive: true });
    document.addEventListener('keydown', stopArrows);
    return () => {
      document.removeEventListener('wheel', stopWheel);
      document.removeEventListener('keydown', stopArrows);
    };
  }, []);

  useEffect(() => {
    if (!searchQuery.trim()) { setSearchResults([]); setSearchOpen(false); return; }
    const token = localStorage.getItem('token');
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      fetch('/api/products', { headers }).then(r => r.json()).catch(() => []),
      fetch('/api/customers', { headers }).then(r => r.json()).catch(() => []),
      fetch('/api/suppliers', { headers }).then(r => r.json()).catch(() => []),
      // 2026-09-18 — and what people wrote ON documents: the same box is
      // called notes, description, comment or reason depending on the form,
      // so the server maps the names (services/noteSources.js) and searches
      // them together. Every hit says which page it belongs to; anything the
      // user may not open is dropped below.
      searchNotes(searchQuery).then(r => r.data?.results || []).catch(() => []),
    ]).then(([products, customers, suppliers, notes]) => {
      const results = [];
      (Array.isArray(products) ? products : products.data || [])
        .filter(p => matchTokens(searchQuery, p.name, p.code, p.barcode))
        .slice(0, 4)
        .forEach(p => results.push({ type: 'Product', label: p.name, sub: `K${p.selling_price ?? ''}`, path: '/stock/items' }));
      (Array.isArray(customers) ? customers : customers.data || [])
        .filter(c => matchTokens(searchQuery, c.name, c.phone, c.email))
        .slice(0, 3)
        .forEach(c => results.push({ type: 'Customer', label: c.name, sub: c.phone || '', path: '/suppliers-customers/customers' }));
      (Array.isArray(suppliers) ? suppliers : suppliers.data || [])
        .filter(s => matchTokens(searchQuery, s.name, s.phone, s.email))
        .slice(0, 3)
        .forEach(s => results.push({ type: 'Supplier', label: s.name, sub: s.phone || '', path: '/suppliers-customers/suppliers' }));
      // The note itself is the label — it is what was searched for — with the
      // document's number, date and amount underneath so a hit can be
      // recognised without opening it.
      (Array.isArray(notes) ? notes : [])
        .filter(n => !n.page || hasPageAccess(n.page))
        .slice(0, 6)
        .forEach(n => results.push({
          type: n.type,
          label: n.note,
          sub: [n.number, n.date, n.amount != null ? `K${Number(n.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null]
            .filter(Boolean).join(' · '),
          path: n.path,
        }));
      setSearchResults(results);
      setSearchOpen(results.length > 0);
    });
  }, [searchQuery]);

  const handleSearchSelect = (path) => {
    navigate(path);
    setSearchQuery('');
    setSearchOpen(false);
  };

  // 2026-09-18 — documents found by their note share one colour: what matters
  // in the list is that the row is a document, not which kind. Anything not
  // named here falls back to that grey-blue.
  const typeColors = { Product: '#2563eb', Customer: '#16a34a', Supplier: '#f59e0b' };
  const typeColor = (t) => typeColors[t] || '#64748b';

  const pageTitle = () => {
    const path = location.pathname;
    const titles = {
      '/dashboard': t('dashboard'), '/pos': t('pos'), '/pos/sales-report': t('salesReport'),
      '/pos/sales-inventory': t('salesInventory'), '/pos/cash-report': t('cashReport'),
      '/pos/sales-bin-card': 'Sales Bin Card',
      '/pos/vat-report': 'VAT Transaction Report',
      '/pos/sales-stock-card': 'Sales Stock Card',
      '/pos/cashier': 'Cashier',
      '/pos/dispatch': 'Dispatch',
      '/hq/overview': 'Overview',
      '/hq/sales-report': 'HQ Sales Report',
      '/hq/route-sales': 'HQ Route Selling',
      '/hq/vat-report': 'HQ VAT Transaction Report',
      '/hq/inventory-report': 'HQ Inventory Report',
      '/hq/cash-position': 'HQ Cash Position',
      '/hq/consolidated-profit': 'HQ Consolidated Profit',
      '/hq/products': 'HQ Products',
      '/hq/purchases': 'HQ Purchases',
      '/hq/confirm-grn': 'Generate GRN',
      '/hq/grn-archive': 'GRN Archive',
      '/hq/variances':   'Transit Variances',
      '/hq/confirm-damages': 'Confirm Damages',
      '/hq/suppliers': 'HQ Suppliers',
      '/stock/incoming': 'Incoming Stock',
      '/stock/items': t('itemDetails'), '/stock/grn': t('grn'), '/stock/siv': t('siv'),
      '/stock/sales-damages': 'Sales Damages',
      '/stock/inventory': t('inventory'), '/stock/adjustments': t('stockAdjustment'),
      '/stock/categories': 'Categories and Units', '/stock/expiry-report': 'Expiry Report', '/stock/stock-count': 'Stock Count',
      '/stock/transfers': 'Inter-Branch Transfers',
      '/accounting/cash-receipts': t('cashReceipt'), '/accounting/payment-vouchers': t('paymentVoucher'),
      '/accounting/cash-book': t('cashBook'), '/accounting/account-payables': t('accountPayables'),
      '/accounting/account-receivables': 'Account Receivables',
      '/accounting/credit-notes': 'Credit Notes',
      '/accounting/capital-account': 'Capital Account',
      '/accounting/dividend-account': 'Dividend Account',
      '/accounting/shareholders': 'Shareholders',
      '/accounting/loans': 'Loan Account',
      '/suppliers-customers/suppliers': t('suppliers'), '/suppliers-customers/customers': t('customers'),
      '/settings/profile': t('profile'), '/settings/system': 'System Settings', '/settings/users': t('users'), '/settings/zra': 'ZRA Smart Invoice', '/settings/backups': 'Backups', '/settings/audit-log': 'Audit Log',
      '/hq/zra-purchases': 'HQ ZRA Purchase Queue',
      '/hq/zra-imports': 'HQ ZRA Import Queue',
      '/messages': 'Messages',
      '/hr': 'HR & Payroll',
      // UX-6 — pages that showed "Dashboard" as their title.
      '/fuel/shifts': 'Attendant Shifts', '/fuel/credit-sales': 'Credit Sales', '/fuel/onecard-sales': '1Card Sales', '/fuel/discount-sales': 'Discount Sales', '/fuel/internal-use': 'Internal Use', '/fuel/rtt-returns': 'RTT Returns',
      '/fuel/cash-report': 'Fuel Cash Report', '/fuel/deliveries': 'Fuel Deliveries', '/fuel/tanks': 'Tanks Setup',
      '/fuel/tank-dips': 'Tank Dips', '/fuel/tank-ledger': 'Tank Ledger', '/fuel/bin-card': 'Fuel Bin Card',
      '/fuel/pumps': 'Pumps & Nozzles', '/fuel/grades': 'Fuel Grades',
      '/fuel/fleet': 'Fleet Customers',
      '/stock/quick-price': 'Quick Price', '/stock/opening-balance': 'Opening Balance', '/stock/branch-prices': 'Branch Prices',
      '/stock/empty-returns': 'Empty Vouchers', '/stock/reconciliation': 'Stock Reconciliation', '/stock/bin-card': t('binCard'),
      '/accounting/hq-deposits': 'HQ Deposits', '/accounting/fx-rates': 'Currency Rates', '/accounting/ap-approvals': 'AP Approvals',
      '/accounting/profit-report': 'Profit Report', '/approvals/discounts': 'Approvals', '/setup': 'Cloud Sync',
    };
    return titles[path] || t('dashboard');
  };

  const initials = user ? `${user.firstName?.[0] || ''}${user.lastName?.[0] || ''}` : 'JD';

  return (
    <div className="app-layout">
      {/* Backdrop: tap outside to close the mobile sidebar. */}
      {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} />}
      {/* Sidebar */}
      {/* 2026-09-11 — the POS small terminal gets the logo's navy menu; PCs
          keep the slate one. */}
      <div className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}${isTerminal58() ? ' terminal-navy' : ''}`}>
        <div className="sidebar-header">
          <img className="sidebar-logo" src={keleteLogo} alt="Kelete" />
          {!collapsed && (
            <div className="sidebar-brand">
              <h2>Kelete{hq ? ' HQ' : ''}</h2>
              {/* 2026-11-28 — what kind of place this is, in its colour (ux/branchType.js) */}
              <p><span className={`k-kind k-kind-${badgeKind}`}>{KIND_LABEL[badgeKind]}</span></p>
            </div>
          )}
          {/* UX-6 — phones: a clear way out of the menu */}
          <button type="button" className="k-drawer-close" onClick={() => setMobileOpen(false)} aria-label="Close menu"><FiX aria-hidden="true" /></button>
        </div>
        {!collapsed && (
          <MenuFinder navRef={navRef} onSearching={onMenuSearching} recent={recentScreens}
            currentPath={location.pathname} onOpenRecent={(path) => navigate(path)} />
        )}

        {/* v1.13.29 — HQ "Pick a branch" dropdown removed. HQ users
            reach a branch by visiting its subdomain directly
            (buseko.keletezm.com, etc.) — cleaner separation. */}

        <nav className={`sidebar-nav${menuSearching ? ' is-searching' : ''}`} ref={navRef} aria-label="Main menu">
          {collapsed && (
            <div className="nav-item k-rail-search" data-k-label="Find a screen (Ctrl K)" title="Find a screen (Ctrl K)"
              onClick={() => { setCollapsed(false); setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })), 40); }}>
              <FiSearch className="nav-icon" />
            </div>
          )}
          {/* HQ Overview — only when serving from bare keletezm.com.
              Sits above Dashboard because it's the natural landing page
              for an HQ operator (cross-branch snapshot, jump-to-branch). */}
          {/* 2026-12-10 — at Head Office one "Overview" item opens the group
              view (it was "HQ Overview", next to a second "Dashboard" showing
              HQ's own empty book, which is now hidden at HQ). While HQ views a
              branch, the branch's Dashboard shows instead. */}
          {hq && !currentHqBranch && hasPageAccess('HQOverview') && (
            <div className={`nav-item ${isActive('/hq/overview') ? 'active' : ''}`} onClick={() => navigate('/hq/overview')} title={collapsed ? 'Overview' : undefined} data-k-label="Overview">
              <FiGrid className="nav-icon" />
              {!collapsed && <span>Overview</span>}
            </div>
          )}
          {/* v1.9.25 — flat HQ items relocated into the existing groups
              (Sales / Store / Accounting / Suppliers & Customers) so the
              sidebar reads the same on HQ and branch. HQ Overview stays
              flat above because it's the landing dashboard, not a group
              child. HQ Products kept hidden (replaced by Store → Item
              Details that pushes to branches automatically). */}

          {/* Dashboard — only for All access users (at HQ: only while viewing a branch) */}
          {isAllAccess() && !(hq && !currentHqBranch) && (
            <div className={`nav-item ${isActive('/dashboard') ? 'active' : ''}`} onClick={() => navigate('/dashboard')} title={collapsed ? t('dashboard') : undefined} data-k-label={t('dashboard')}>
              <FiGrid className="nav-icon" />
              {!collapsed && <span>{t('dashboard')}</span>}
            </div>
          )}

          {/* 2026-09-14 — Messages: in-app chat for every signed-in user. */}
          {chatAvailable && (
          <div className={`nav-item ${isActive('/messages') ? 'active' : ''}`} onClick={() => navigate('/messages')} title={collapsed ? 'Messages' : undefined} data-k-label="Messages">
            <FiMessageSquare className="nav-icon" />
            {!collapsed && <span>Messages</span>}
            {!collapsed && chatUnread > 0 && <SidebarBadge n={chatUnread} />}
          </div>
          )}

          {/* Kelete Fuel Station. Access (business decision 2026-11-18): deliveries for
              Managers / Supervisors / Administrators; pumps and fuel grades (prices) for
              Administrators; Tanks shows tank set-up to Administrators, dips/ledger to all.
              Shown only at a fuel station: hidden at a shop and at head office (ux/branchType.js). */}
          {isFuelMode && (collapsed ? (
            <div className={`nav-item ${isGroupActive(['/fuel']) ? 'active' : ''}`} onClick={() => openFromRail('fuel')} title="Fuel Station" data-k-label="Fuel Station">
              <FiDownloadCloud className="nav-icon" />
            </div>
          ) : (
            <>
              <div className={`nav-group-header ${isGroupActive(['/fuel']) ? 'active' : ''}`} onClick={() => toggleGroup('fuel')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiDownloadCloud className="nav-icon" />
                  <span>Fuel Station</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.fuel ? 'open' : ''}`} />
              </div>
              {openGroups.fuel && (
                <div className="nav-children">
                  {!hq && hasPageAccess('FuelShifts') && (
                  <div className={`nav-item ${isActive('/fuel/shifts') ? 'active' : ''}`} onClick={() => navigate('/fuel/shifts')}>
                    <FiClipboard className="nav-icon" /> <span>Attendant Shifts</span>
                  </div>
                  )}
                  {!hq && hasPageAccess('CreditSales') && (
                  <div className={`nav-item ${isActive('/fuel/credit-sales') ? 'active' : ''}`} onClick={() => navigate('/fuel/credit-sales')}>
                    <FiCreditCard className="nav-icon" /> <span>Credit Sales</span>
                  </div>
                  )}
                  {/* Fleet Customers sidebar entry hidden — use the single Customers
                      registry instead. Page + route still wired for legacy links
                      and for the one-off Fleet Merge tool (Administrator only). */}
                  {!hq && hasPageAccess('FuelCard') && (
                  <div className={`nav-item ${isActive('/fuel/onecard-sales') ? 'active' : ''}`} onClick={() => navigate('/fuel/onecard-sales')}>
                    <FiCreditCard className="nav-icon" /> <span>1Card Sales</span>
                  </div>
                  )}
                  {!hq && hasPageAccess('FuelDiscount') && (
                  <div className={`nav-item ${isActive('/fuel/discount-sales') ? 'active' : ''}`} onClick={() => navigate('/fuel/discount-sales')}>
                    <FiCreditCard className="nav-icon" /> <span>Discount Sales</span>
                  </div>
                  )}
                  {!hq && hasPageAccess('FuelInternal') && (
                  <div className={`nav-item ${isActive('/fuel/internal-use') ? 'active' : ''}`} onClick={() => navigate('/fuel/internal-use')}>
                    <FiCreditCard className="nav-icon" /> <span>Internal Use</span>
                  </div>
                  )}
                  {!hq && hasPageAccess('FuelRtt') && (
                  <div className={`nav-item ${isActive('/fuel/rtt-returns') ? 'active' : ''}`} onClick={() => navigate('/fuel/rtt-returns')}>
                    <FiCreditCard className="nav-icon" /> <span>RTT Returns</span>
                  </div>
                  )}
                  {!hq && hasPageAccess('FuelCashReport') && (
                  <div className={`nav-item ${isActive('/fuel/cash-report') ? 'active' : ''}`} onClick={() => navigate('/fuel/cash-report')}>
                    <FiDollarSign className="nav-icon" /> <span>Fuel Cash Report</span>
                  </div>
                  )}
                  {!hq && ['Administrator', 'Manager', 'Supervisor'].includes(user?.role) && hasPageAccess('FuelDeliveries') && (
                  <div className={`nav-item ${isActive('/fuel/deliveries') ? 'active' : ''}`} onClick={() => navigate('/fuel/deliveries')}>
                    <FiDownload className="nav-icon" /> <span>Fuel Deliveries</span>
                    {badges.fuel_deliveries_pending > 0 && <SidebarBadge n={badges.fuel_deliveries_pending} />}
                  </div>
                  )}
                  {/* One "Tanks" entry for all 4 tank pages — the page has tabs
                      inside for Tanks / Tank Dips / Tank Ledger / Fuel Bin Card,
                      and each tab gates itself by its own permission. Sidebar
                      lands the user on the first tab they have access to. */}
                  {!hq && (hasPageAccess('TankDips') || hasPageAccess('TankLedger') || hasPageAccess('FuelBinCard') || hasPageAccess('TankConfig')) && (() => {
                    const tanksHref = hasPageAccess('TankDips') ? '/fuel/tank-dips'
                      : hasPageAccess('TankLedger') ? '/fuel/tank-ledger'
                      : hasPageAccess('FuelBinCard') ? '/fuel/bin-card'
                      : '/fuel/tanks';
                    const onAnyTank = ['/fuel/tank-dips', '/fuel/tank-ledger', '/fuel/bin-card', '/fuel/tanks'].some(p => isActive(p));
                    return (
                      <div className={`nav-item ${onAnyTank ? 'active' : ''}`} onClick={() => navigate(tanksHref)}>
                        <FiHardDrive className="nav-icon" /> <span>Tanks</span>
                      </div>
                    );
                  })()}
                  {!hq && ['Administrator', 'Manager', 'Supervisor'].includes(user?.role) && hasPageAccess('FuelPumps') && (
                  <div className={`nav-item ${isActive('/fuel/pumps') ? 'active' : ''}`} onClick={() => navigate('/fuel/pumps')}>
                    <FiSliders className="nav-icon" /> <span>Pumps &amp; Nozzles</span>
                  </div>
                  )}
                  {user?.role === 'Administrator' && (<>
                  <div className={`nav-item ${isActive('/fuel/grades') ? 'active' : ''}`} onClick={() => navigate('/fuel/grades')}>
                    <FiTag className="nav-icon" /> <span>Fuel Grades</span>
                  </div>
                  </>)}
                </div>
              )}
            </>
          ))}

          {/* Sales Group.
              v1.9.25 — Group now renders on HQ too so HQ Sales Report can
              live inside it instead of as a flat top-level entry. The
              existing branch-only children stay gated with !hq; the HQ
              Sales Report child is gated with hq. */}
          {((hq && hasPageAccess('HQSalesReport')) || (!hq && hasPageAccess('POS', 'Cashier', 'Dispatch', 'SalesReport', 'SalesInventory', 'CashReport', 'SalesBinCard', 'VATReport', 'SalesStockCard'))) && (collapsed ? (
            <div className={`nav-item ${isGroupActive(['/pos', '/hq/sales-report', '/hq/route-sales', '/hq/vat-report']) ? 'active' : ''}`} onClick={() => openFromRail('pos')} title={t('sales')} data-k-label={t('sales')}>
              <FiShoppingCart className="nav-icon" />
            </div>
          ) : (
            <>
              <div className={`nav-group-header ${isGroupActive(['/pos', '/hq/sales-report', '/hq/route-sales', '/hq/vat-report']) ? 'active' : ''}`} onClick={() => toggleGroup('pos')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiShoppingCart className="nav-icon" />
                  <span>{t('sales')}</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.pos ? 'open' : ''}`} />
              </div>
              {openGroups.pos && (
                <div className="nav-children">
                  {/* v1.9.25 — HQ Sales Report sits inside the Sales group
                      (HQ-only). Branch never sees this; HQ never sees the
                      branch /pos/sales-report below. */}
                  {hq && hasPageAccess('HQSalesReport') && (
                    <div className={`nav-item ${isActive('/hq/sales-report') ? 'active' : ''}`} onClick={() => navigate('/hq/sales-report')}>
                      <FiFileText className="nav-icon" /> <span>HQ Sales Report</span>
                    </div>
                  )}
                  {/* 2026-09-15 — route sellers' sales per depot; same permission as HQ Sales Report.
                      2026-12-10 — hidden: Kelete has no route sellers (Red Sea's
                      distribution trade). The page still works at /hq/route-sales. */}
                  {SHOW_ROUTE_SELLING && hq && hasPageAccess('HQSalesReport') && (
                    <div className={`nav-item ${isActive('/hq/route-sales') ? 'active' : ''}`} onClick={() => navigate('/hq/route-sales')}>
                      <FiTruck className="nav-icon" /> <span>HQ Route Selling</span>
                    </div>
                  )}
                  {/* HQ VAT Report — hidden in Kelete (no VAT reporting UI
                      needed for a filling station). */}
                  {false && hq && hasPageAccess('HQVatReport') && (
                    <div className={`nav-item ${isActive('/hq/vat-report') ? 'active' : ''}`} onClick={() => navigate('/hq/vat-report')}>
                      <FiFileText className="nav-icon" /> <span>HQ VAT Report</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('POS') && (
                    <div className={`nav-item ${isActive('/pos') ? 'active' : ''}`} onClick={() => navigate('/pos')}>
                      <FiShoppingCart className="nav-icon" /> <span>{t('pos')}</span>
                    </div>
                  )}
                  {/* v1.9.25 — all the branch-side Sales children gate on
                      !hq so HQ only sees HQ Sales Report above. */}
                  {!hq && (workflowMode === 'three_station' || workflowMode === 'two_station') && hasPageAccess('Cashier') && (
                    <div className={`nav-item ${isActive('/pos/cashier') ? 'active' : ''}`} onClick={() => navigate('/pos/cashier')}>
                      <FiCreditCard className="nav-icon" /> <span>Cashier</span>
                      {badges.cashier_pending > 0 && <SidebarBadge n={badges.cashier_pending} />}
                    </div>
                  )}
                  {!hq && (workflowMode === 'three_station' || workflowMode === 'pos_dispatch') && hasPageAccess('Dispatch') && (
                    <div className={`nav-item ${isActive('/pos/dispatch') ? 'active' : ''}`} onClick={() => navigate('/pos/dispatch')}>
                      <FiPackage className="nav-icon" /> <span>Dispatch</span>
                      {badges.dispatch_pending > 0 && <SidebarBadge n={badges.dispatch_pending} />}
                    </div>
                  )}
                  {!hq && hasPageAccess('SalesReport') && (
                    <div className={`nav-item ${isActive('/pos/sales-report') ? 'active' : ''}`} onClick={() => navigate('/pos/sales-report')}>
                      <FiFileText className="nav-icon" /> <span>{t('salesReport')}</span>
                    </div>
                  )}
                  {!hq && kind !== 'shop' && hasPageAccess('SalesInventory') && (
                    <div className={`nav-item ${isActive('/pos/sales-inventory') ? 'active' : ''}`} onClick={() => navigate('/pos/sales-inventory')}>
                      <FiList className="nav-icon" /> <span>{t('salesInventory')}</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('CashReport') && (
                    <div className={`nav-item ${isActive('/pos/cash-report') ? 'active' : ''}`} onClick={() => navigate('/pos/cash-report')}>
                      <FiDollarSign className="nav-icon" /> <span>{t('cashReport')}</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('SalesBinCard') && (
                    <div className={`nav-item ${isActive('/pos/sales-bin-card') ? 'active' : ''}`} onClick={() => navigate('/pos/sales-bin-card')}>
                      <FiBook className="nav-icon" /> <span>Sales Bin Card</span>
                    </div>
                  )}
                  {/* VAT Transaction Report — hidden in Kelete. */}
                  {false && !hq && hasPageAccess('VATReport') && (
                    <div className={`nav-item ${isActive('/pos/vat-report') ? 'active' : ''}`} onClick={() => navigate('/pos/vat-report')}>
                      <FiBook className="nav-icon" /> <span>VAT Transaction Report</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('SalesStockCard') && (
                    <div className={`nav-item ${isActive('/pos/sales-stock-card') ? 'active' : ''}`} onClick={() => navigate('/pos/sales-stock-card')}>
                      <FiList className="nav-icon" /> <span>Sales Stock Card</span>
                    </div>
                  )}
                </div>
              )}
            </>
          ))}

          {/* Stock Group */}
          {collapsed && hasPageAccess('Items', 'QuickPrice', 'OpeningBalance', 'SalesReturns', 'EmptyVouchers', 'StockReconciliation', 'IncomingStock', 'BranchTransfers', 'Categories', 'HQInventoryReport', 'HQPurchases', 'HQConfirmGrn', 'HQGrnArchive', 'HQVariances', 'HQConfirmDamages') && (
            <div className={`nav-item ${isGroupActive(['/stock', '/hq/inventory-report', '/hq/purchases', '/hq/confirm-grn', '/hq/grn-archive', '/hq/variances', '/hq/confirm-damages']) ? 'active' : ''}`} onClick={() => openFromRail('stock')} title={t('store')} data-k-label={t('store')}>
              <FiPackage className="nav-icon" />
            </div>
          )}
          {!collapsed && hasPageAccess('Items', 'QuickPrice', 'OpeningBalance', 'SalesReturns', 'EmptyVouchers', 'StockReconciliation', 'IncomingStock', 'BranchTransfers', 'Categories', 'HQInventoryReport', 'HQPurchases', 'HQConfirmGrn', 'HQGrnArchive', 'HQVariances', 'HQConfirmDamages') && (
            <>
              <div className={`nav-group-header ${isGroupActive(['/stock']) ? 'active' : ''}`} onClick={() => toggleGroup('stock')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiPackage className="nav-icon" />
                  <span>{t('store')}</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.stock ? 'open' : ''}`} />
              </div>
              {openGroups.stock && (
                <div className="nav-children">
                  {hasPageAccess('Items') && (
                    <div className={`nav-item ${isActive('/stock/items') ? 'active' : ''}`} onClick={() => navigate('/stock/items')}>
                      <FiFileText className="nav-icon" /> <span>{t('itemDetails')}</span>
                    </div>
                  )}
                  {/* v1.9.25 — HQ procurement + stock supervision children
                      relocated from the flat top-level into the Store group.
                      All gated with `hq`; branches never see them. */}
                  {hq && hasPageAccess('HQInventoryReport') && (
                    <div className={`nav-item ${isActive('/hq/inventory-report') ? 'active' : ''}`} onClick={() => navigate('/hq/inventory-report')}>
                      <FiPackage className="nav-icon" /> <span>HQ Inventory</span>
                    </div>
                  )}
                  {hq && hasPageAccess('HQPurchases') && (
                    <div className={`nav-item ${isActive('/hq/purchases') ? 'active' : ''}`} onClick={() => navigate('/hq/purchases')}>
                      <FiClipboard className="nav-icon" /> <span>HQ Purchases</span>
                    </div>
                  )}
                  {SHOW_ZRA && hq && user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/hq/zra-purchases') ? 'active' : ''}`} onClick={() => navigate('/hq/zra-purchases')}>
                      <FiDownloadCloud className="nav-icon" /> <span>HQ ZRA Purchase Queue</span>
                    </div>
                  )}
                  {SHOW_ZRA && hq && user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/hq/zra-imports') ? 'active' : ''}`} onClick={() => navigate('/hq/zra-imports')}>
                      <FiDownloadCloud className="nav-icon" /> <span>HQ ZRA Import Queue</span>
                    </div>
                  )}
                  {hq && hasPageAccess('HQConfirmGrn') && (
                    <div className={`nav-item ${isActive('/hq/confirm-grn') ? 'active' : ''}`} onClick={() => navigate('/hq/confirm-grn')}>
                      <FiCheckCircle className="nav-icon" /> <span>Generate GRN</span>
                      {badges.hq_pending_grn > 0 && <SidebarBadge n={badges.hq_pending_grn} />}
                    </div>
                  )}
                  {hq && hasPageAccess('HQGrnArchive') && (
                    <div className={`nav-item ${isActive('/hq/grn-archive') ? 'active' : ''}`} onClick={() => navigate('/hq/grn-archive')}>
                      <FiInbox className="nav-icon" /> <span>GRN Archive</span>
                    </div>
                  )}
                  {hq && hasPageAccess('HQVariances') && (
                    <div className={`nav-item ${isActive('/hq/variances') ? 'active' : ''}`} onClick={() => navigate('/hq/variances')}>
                      <FiAlertTriangle className="nav-icon" /> <span>Transit Variances</span>
                      {badges.hq_pending_variances > 0 && <SidebarBadge n={badges.hq_pending_variances} />}
                    </div>
                  )}
                  {hq && hasPageAccess('HQConfirmDamages') && (
                    <div className={`nav-item ${isActive('/hq/confirm-damages') ? 'active' : ''}`} onClick={() => navigate('/hq/confirm-damages')}>
                      <FiAlertTriangle className="nav-icon" /> <span>Confirm Damages</span>
                      {badges.hq_pending_damages > 0 && <SidebarBadge n={badges.hq_pending_damages} />}
                    </div>
                  )}
                  {/* v1.8.34 — Quick Price Update. Bulk selling-price editor.
                      Branch-only (HQ doesn't manage prices) and gated by
                      Items:Edit so cashier-supervisors can adjust prices
                      without full item-edit rights. */}
                  {!hq && hasPageAccess('QuickPrice') && (
                    <div className={`nav-item ${isActive('/stock/quick-price') ? 'active' : ''}`} onClick={() => navigate('/stock/quick-price')}>
                      <FiDollarSign className="nav-icon" /> <span>Quick Price</span>
                    </div>
                  )}
                  {/* v1.13.153 — Opening Balance. Branch-only for the same
                      reason Quick Price is: an opening balance states what a
                      BRANCH holds, and HQ carries no sellable stock. */}
                  {!hq && hasPageAccess('OpeningBalance') && (
                    <div className={`nav-item ${isActive('/stock/opening-balance') ? 'active' : ''}`} onClick={() => navigate('/stock/opening-balance')}>
                      <FiDollarSign className="nav-icon" /> <span>Opening Balance</span>
                    </div>
                  )}
                  {/* v1.13.154 — Branch Prices. HQ ONLY, the mirror image of
                      Quick Price: that one is branch-side and prices the branch
                      you are in, this one prices a branch you are not in. */}
                  {hq && hasPageAccess('Items') && (
                    <div className={`nav-item ${isActive('/stock/branch-prices') ? 'active' : ''}`} onClick={() => navigate('/stock/branch-prices')}>
                      <FiDollarSign className="nav-icon" /> <span>Branch Prices</span>
                    </div>
                  )}
                  {/* v1.8.9 — at HQ, the Store group keeps only Item Details
                      + Categories and Units (HQ-owned data pushed to branches).
                      Everything else here (GRN, SIV, Sales Damages, Bin Card,
                      Stock Count, Incoming Stock, Inter-Branch Transfers …)
                      is branch-side operational. Hidden when !hq is false. */}
                  {/* v1.8.29 — GRN hidden on branches TEMPORARILY until
                      HQ purchase-order flow is wired up. Branch will only
                      receive stock via Inter-Branch Transfer or HQ PO. */}
                  {false && !hq && showLegacyProcurement && hasPageAccess('GRN') && (
                    <div className={`nav-item ${isActive('/stock/grn') ? 'active' : ''}`} onClick={() => navigate('/stock/grn')}>
                      <FiDownload className="nav-icon" /> <span>{t('grn')}</span>
                    </div>
                  )}
                  {!hq && !branchOnly && hasPageAccess('SIV') && (
                    <div className={`nav-item ${isActive('/stock/siv') ? 'active' : ''}`} onClick={() => navigate('/stock/siv')}>
                      <FiUpload className="nav-icon" /> <span>{t('siv')}</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('SalesReturns') && (
                    <div className={`nav-item ${isActive('/stock/sales-damages') ? 'active' : ''}`} onClick={() => navigate('/stock/sales-damages')}>
                      <FiCornerDownLeft className="nav-icon" /> <span>Sales Damages</span>
                    </div>
                  )}
                  {/* Empty Vouchers — hidden in Kelete (filling-station fork
                      doesn't use the bottle-return / bearer-slip concept). */}
                  {false && !hq && hasPageAccess('EmptyVouchers') && (
                    <div className={`nav-item ${isActive('/store/empty-vouchers') ? 'active' : ''}`} onClick={() => navigate('/store/empty-vouchers')}>
                      <FiPackage className="nav-icon" /> <span>Empty Vouchers</span>
                    </div>
                  )}
                  {/* v1.8.29 — Store > Inventory ('Store Stock card')
                      hidden on branches TEMPORARILY until HQ flow stabilises.
                      Re-enable when stock-receipt-via-HQ is fully working. */}
                  {false && !hq && hasPageAccess('Inventory') && (
                    <div className={`nav-item ${isActive('/stock/inventory') ? 'active' : ''}`} onClick={() => navigate('/stock/inventory')}>
                      <FiList className="nav-icon" /> <span>{t('inventory')}</span>
                    </div>
                  )}
                  {/* v1.8.29 — Store > Bin Card hidden on branches per
                      user request. Route still works for direct URL access. */}
                  {false && !hq && hasPageAccess('BinCard') && (
                    <div className={`nav-item ${isActive('/stock/bin-card') ? 'active' : ''}`} onClick={() => navigate('/stock/bin-card')}>
                      <FiList className="nav-icon" /> <span>{t('binCard')}</span>
                    </div>
                  )}
                  {/* Stock Adjustment — replaced by Stock Reconciliation (Store floor). Hidden but route still works in case of legacy access. */}
                  {false && hasPageAccess('StockAdjustment') && (
                    <div className={`nav-item ${isActive('/stock/adjustments') ? 'active' : ''}`} onClick={() => navigate('/stock/adjustments')}>
                      <FiSliders className="nav-icon" /> <span>{t('stockAdjustment')}</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('StockReconciliation') && (
                    <div className={`nav-item ${isActive('/stock/reconciliation') ? 'active' : ''}`} onClick={() => navigate('/stock/reconciliation')}>
                      <FiCheckCircle className="nav-icon" /> <span>Stock Reconciliation</span>
                    </div>
                  )}
                  {/* v1.8.29 — Categories and Units hidden on branches
                      (HQ-owned data; branch never edits it). Visible at HQ. */}
                  {hq && hasPageAccess('Categories') && (
                    <div className={`nav-item ${isActive('/stock/categories') ? 'active' : ''}`} onClick={() => navigate('/stock/categories')}>
                      <FiList className="nav-icon" /> <span>Categories and Units</span>
                    </div>
                  )}
                  {/* v1.8.29 — Expiry Report + Stock Count hidden on
                      branches per user request. Permanent (to be removed). */}
                  {false && !hq && hasPageAccess('ExpiryReport') && (
                    <div className={`nav-item ${isActive('/stock/expiry-report') ? 'active' : ''}`} onClick={() => navigate('/stock/expiry-report')}>
                      <FiAlertTriangle className="nav-icon" /> <span>Expiry Report</span>
                    </div>
                  )}
                  {false && !hq && hasPageAccess('StockCount') && (
                    <div className={`nav-item ${isActive('/stock/stock-count') ? 'active' : ''}`} onClick={() => navigate('/stock/stock-count')}>
                      <FiClipboard className="nav-icon" /> <span>Stock Count</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('IncomingStock') && (
                    <div className={`nav-item ${isActive('/stock/incoming') ? 'active' : ''}`} onClick={() => navigate('/stock/incoming')}>
                      <FiInbox className="nav-icon" /> <span>Incoming Stock</span>
                      {badges.incoming_stock > 0 && <SidebarBadge n={badges.incoming_stock} />}
                    </div>
                  )}
                  {!hq && hasPageAccess('BranchTransfers') && (
                    <div className={`nav-item ${isActive('/stock/transfers') ? 'active' : ''}`} onClick={() => navigate('/stock/transfers')}>
                      <FiTruck className="nav-icon" /> <span>Inter-Branch Transfers</span>
                      {badges.incoming_transfers > 0 && <SidebarBadge n={badges.incoming_transfers} />}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Accounting Group.
              v1.8.9 — Originally hidden on HQ (no per-tenant till).
              v1.8.61 — HQ now needs Cash Book + HQ Deposits inbox, so the
              group renders on HQ too. Per-item visibility flags below keep
              HQ from seeing branch-only entries (Cash Receipt / PV /
              Receivables / Profit Report). */}
          {collapsed && hasPageAccess('CashReceipt', 'PaymentVoucher', 'PvTypes', 'CashBook', 'AccountPayables', 'AccountReceivables', 'ProfitReport', 'HQCashPosition', 'HQConsolidatedProfit', 'APConfirm', 'APCheck', 'APApprove', 'APPay', 'APPaid', 'APAll', 'HQDeposits', 'CreditNotes', 'CapitalAccount', 'DividendAccount', 'Shareholders', 'LoanAccount') && (
            <div className={`nav-item ${isGroupActive(['/accounting', '/hq/cash-position', '/hq/consolidated-profit']) ? 'active' : ''}`} onClick={() => openFromRail('accounting')} title={t('accounting')} data-k-label={t('accounting')}>
              <FiDollarSign className="nav-icon" />
            </div>
          )}
          {!collapsed && hasPageAccess('CashReceipt', 'PaymentVoucher', 'PvTypes', 'CashBook', 'AccountPayables', 'AccountReceivables', 'ProfitReport', 'HQCashPosition', 'HQConsolidatedProfit', 'APConfirm', 'APCheck', 'APApprove', 'APPay', 'APPaid', 'APAll', 'HQDeposits', 'CreditNotes', 'CapitalAccount', 'DividendAccount', 'Shareholders', 'LoanAccount') && (
            <>
              <div className={`nav-group-header ${isGroupActive(['/accounting']) ? 'active' : ''}`} onClick={() => toggleGroup('accounting')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiDollarSign className="nav-icon" />
                  <span>{t('accounting')}</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.accounting ? 'open' : ''}`} />
              </div>
              {openGroups.accounting && (
                <div className="nav-children">
                  {/* v1.9.25 — HQ Cash Position relocated from the flat
                      top-level into the Accounting group. */}
                  {hq && hasPageAccess('HQCashPosition') && (
                    <div className={`nav-item ${isActive('/hq/cash-position') ? 'active' : ''}`} onClick={() => navigate('/hq/cash-position')}>
                      <FiDollarSign className="nav-icon" /> <span>HQ Cash Position</span>
                    </div>
                  )}
                  {/* Cash Receipt / Payment Voucher.
                      v1.8.9 hid these on HQ under the assumption that HQ
                      had no till of its own — only Branch → HQ deposits.
                      v1.10.40 — HQ does run a real till (its own opening
                      balance, its own Cash Book with USD/FRA/K columns).
                      CR + PV are the two entry points that FEED that
                      Cash Book, so hiding them on HQ made it impossible
                      to record HQ-side inflows (rent, refunds) or
                      outflows (utilities, staff advances). Now shown on
                      HQ too. AR + Profit Report stay branch-only for now
                      (separate scopes; ask when needed). */}
                  {hasPageAccess('CashReceipt') && (
                    <div className={`nav-item ${isActive('/accounting/cash-receipts') ? 'active' : ''}`} onClick={() => navigate('/accounting/cash-receipts')}>
                      <FiBook className="nav-icon" /> <span>{t('cashReceipt')}</span>
                    </div>
                  )}
                  {hasPageAccess('PaymentVoucher') && (
                    <div className={`nav-item ${isActive('/accounting/payment-vouchers') ? 'active' : ''}`} onClick={() => navigate('/accounting/payment-vouchers')}>
                      <FiCreditCard className="nav-icon" /> <span>{t('paymentVoucher')}</span>
                      {hq && hqExpensePending > 0 && <SidebarBadge n={hqExpensePending} />}
                    </div>
                  )}
                  {hasPageAccess('CashBook') && (
                    <div className={`nav-item ${isActive('/accounting/cash-book') ? 'active' : ''}`} onClick={() => navigate('/accounting/cash-book')}>
                      <FiClipboard className="nav-icon" /> <span>{t('cashBook')}</span>
                    </div>
                  )}
                  {/* v1.8.59 — Branch → HQ Cash Deposit workflow.
                      Merged INTO Cash Book as a tab (v1.13.11) — this
                      standalone menu item is hidden but the route stays
                      wired for direct-URL access. */}
                  {false && hasPageAccess('CashBook') && (
                    <div className={`nav-item ${isActive('/accounting/hq-deposits') ? 'active' : ''}`} onClick={() => navigate('/accounting/hq-deposits')}>
                      <FiSend className="nav-icon" /> <span>HQ Deposits</span>
                    </div>
                  )}
                  {!hq && isDualCurrency && hasPageAccess('FxRates') && (
                    <div className={`nav-item ${isActive('/accounting/fx-rates') ? 'active' : ''}`} onClick={() => navigate('/accounting/fx-rates')}>
                      <FiDollarSign className="nav-icon" /> <span>Currency Rates</span>
                    </div>
                  )}
                  {/* v1.8.29 — Account Payables hidden on branches per
                      user request (branch doesn't manage supplier AP). */}
                  {hq && showLegacyProcurement && hasPageAccess('AccountPayables') && (
                    <div className={`nav-item ${isActive('/accounting/account-payables') ? 'active' : ''}`} onClick={() => navigate('/accounting/account-payables')}>
                      <FiFileText className="nav-icon" /> <span>{t('accountPayables')}</span>
                    </div>
                  )}
                  {/* v1.13.30 — AP approval queue for the Store→Accounts→Finance→Cashier chain. */}
                  {hq && hasPageAccess('APConfirm', 'APCheck', 'APApprove', 'APPay') && (
                    <div className={`nav-item ${isActive('/accounting/ap-approvals') ? 'active' : ''}`} onClick={() => navigate('/accounting/ap-approvals')}>
                      <FiCheckCircle className="nav-icon" /> <span>AP Approvals</span>
                    </div>
                  )}
                  {/* HQ keeps Account Receivables under Accounting. Branch
                      moves it to the Customers group (a customer view there). */}
                  {hq && hasPageAccess('AccountReceivables') && (
                    <div className={`nav-item ${isActive('/accounting/account-receivables') ? 'active' : ''}`} onClick={() => navigate('/accounting/account-receivables')}>
                      <FiFileText className="nav-icon" /> <span>Account Receivables</span>
                    </div>
                  )}
                  {/* 2026-09-04 — branches get Credit Notes too. The damage is
                      seen at the depot, so the depot raises the note; HQ still
                      confirms it before it reduces anything, via AP Approvals.
                      Previously HQ-only, which meant a depot had to phone in a
                      breakage for someone else to record. */}
                  {hasPageAccess('CreditNotes') && (
                    <div className={`nav-item ${isActive('/accounting/credit-notes') ? 'active' : ''}`} onClick={() => navigate('/accounting/credit-notes')}>
                      <FiCreditCard className="nav-icon" /> <span>Credit Notes</span>
                    </div>
                  )}
                  {!branchOnly && hasPageAccess('CapitalAccount') && (
                    <div className={`nav-item ${isActive('/accounting/capital-account') ? 'active' : ''}`} onClick={() => navigate('/accounting/capital-account')}>
                      <FiTrendingUp className="nav-icon" /> <span>Capital Account</span>
                    </div>
                  )}
                  {!branchOnly && hasPageAccess('DividendAccount') && (
                    <div className={`nav-item ${isActive('/accounting/dividend-account') ? 'active' : ''}`} onClick={() => navigate('/accounting/dividend-account')}>
                      <FiDollarSign className="nav-icon" /> <span>Dividend Account</span>
                    </div>
                  )}
                  {!branchOnly && hasPageAccess('Shareholders') && (
                    <div className={`nav-item ${isActive('/accounting/shareholders') ? 'active' : ''}`} onClick={() => navigate('/accounting/shareholders')}>
                      <FiUsers className="nav-icon" /> <span>Shareholders</span>
                    </div>
                  )}
                  {!branchOnly && hasPageAccess('LoanAccount') && (
                    <div className={`nav-item ${isActive('/accounting/loans') ? 'active' : ''}`} onClick={() => navigate('/accounting/loans')}>
                      <FiTrendingDown className="nav-icon" /> <span>Loan Account</span>
                    </div>
                  )}
                  {!hq && hasPageAccess('ProfitReport') && (
                    <div className={`nav-item ${isActive('/accounting/profit-report') ? 'active' : ''}`} onClick={() => navigate('/accounting/profit-report')}>
                      <FiTrendingUp className="nav-icon" /> <span>Profit Report</span>
                    </div>
                  )}
                  {/* v1.13.62 — HQ Consolidated Profit. Group Net across all
                      branches, all in K (Kelete is K-only), minus HQ overhead.
                      HQ-only. 2026-09-15 — gated by the HQConsolidatedProfit permission. */}
                  {hq && hasPageAccess('HQConsolidatedProfit') && (
                    <div className={`nav-item ${isActive('/hq/consolidated-profit') ? 'active' : ''}`} onClick={() => navigate('/hq/consolidated-profit')}>
                      <FiTrendingUp className="nav-icon" /> <span>HQ Consolidated Profit</span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Suppliers & Customers Group.
              v1.9.25 — Group now renders on HQ too so HQ Suppliers can live
              inside it instead of as a flat top-level entry. Branch shows
              Customers (and legacy Suppliers when enabled); HQ shows HQ
              Suppliers. */}
          {collapsed && hasPageAccess('Customers', hq ? 'HQSuppliers' : 'AccountReceivables') && (
            <div className={`nav-item ${isGroupActive(['/suppliers-customers', '/accounting/account-receivables']) ? 'active' : ''}`} onClick={() => openFromRail('suppliersCustomers')} title="Customers" data-k-label="Customers">
              <FiUsers className="nav-icon" />
            </div>
          )}
          {!collapsed && hasPageAccess('Customers', hq ? 'HQSuppliers' : 'AccountReceivables') && (
            <>
              <div className={`nav-group-header ${isGroupActive(['/suppliers-customers', '/hq/suppliers', '/accounting/account-receivables']) ? 'active' : ''}`} onClick={() => toggleGroup('suppliersCustomers')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiUsers className="nav-icon" />
                  <span>{hq ? 'Suppliers & Customers' : 'Customers'}</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.suppliersCustomers ? 'open' : ''}`} />
              </div>
              {openGroups.suppliersCustomers && (
                <div className="nav-children">
                  {/* Kelete: branch-level Suppliers hidden (procurement lives
                      at HQ). HQ Suppliers menu stays. */}
                  {hq && hasPageAccess('HQSuppliers') && (
                    <div className={`nav-item ${isActive('/hq/suppliers') ? 'active' : ''}`} onClick={() => navigate('/hq/suppliers')}>
                      <FiUsers className="nav-icon" /> <span>HQ Suppliers</span>
                    </div>
                  )}
                  {false && !hq && isFuelMode && hasPageAccess('Suppliers') && (
                    <div className={`nav-item ${isActive('/suppliers-customers/suppliers') ? 'active' : ''}`} onClick={() => navigate('/suppliers-customers/suppliers')}>
                      <FiUserPlus className="nav-icon" /> <span>{t('suppliers')}</span>
                    </div>
                  )}
                  {hasPageAccess('Customers') && (
                    <div className={`nav-item ${isActive('/suppliers-customers/customers') ? 'active' : ''}`} onClick={() => navigate('/suppliers-customers/customers')}>
                      <FiUser className="nav-icon" /> <span>{t('customers')}</span>
                    </div>
                  )}
                  {/* Branch keeps Account Receivables alongside Customers (it
                      is a customer view there). HQ shows AR under Accounting. */}
                  {!hq && hasPageAccess('AccountReceivables') && (
                    <div className={`nav-item ${isActive('/accounting/account-receivables') ? 'active' : ''}`} onClick={() => navigate('/accounting/account-receivables')}>
                      <FiFileText className="nav-icon" /> <span>Account Receivables</span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Approvals — admin-only top-level entry. Red badge shows the
              count of pending discount requests. Polled every 10s in the
              useEffect above. v1.8.9 — hidden at HQ (discount requests
              originate at branches, never at HQ). */}
          {/* 2026-09-03 — Approvals hidden: Red Sea does not use the discount
              approval flow, and Red Sea gives no discounts to anyone. Route stays
              wired for direct-URL access. Never had a permission of its own, so
              there is no key to revoke — hiding it here is the whole switch. */}
          {false && !hq && !collapsed && user?.role === 'Administrator' && (
            <div
              className={`nav-item ${isActive('/approvals/discounts') ? 'active' : ''}`}
              onClick={() => navigate('/approvals/discounts')}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <FiTag className="nav-icon" /> <span>Approvals</span>
              </div>
              {pendingDiscountCount > 0 && (
                <span style={{ minWidth: 22, height: 22, padding: '0 6px', borderRadius: 11, background: '#dc2626', color: '#fff', fontSize: 11, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginRight: 4 }}>
                  {pendingDiscountCount > 99 ? '99+' : pendingDiscountCount}
                </span>
              )}
            </div>
          )}

          {/* HR & Payroll — rendered with the same top-level alignment as
              Settings / Customers (nav-group-header styling, no chevron
              because it has no children). */}
          {hasPageAccess('HR', ...(hq ? ['HRApprove', 'HRPay'] : [])) && (collapsed ? (
            <div className={`nav-item ${isActive('/hr') ? 'active' : ''}`} onClick={() => navigate('/hr')} title="HR & Payroll" data-k-label="HR & Payroll">
              <FiUsers className="nav-icon" />
            </div>
          ) : (
            <div className={`nav-group-header ${isActive('/hr') ? 'active' : ''}`} onClick={() => navigate('/hr')} data-k-label="HR & Payroll">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <FiUsers className="nav-icon" />
                <span>HR &amp; Payroll</span>
              </div>
            </div>
          ))}

          {/* Settings Group — All Access users only */}
          {collapsed && isAllAccess() && (
            <div className={`nav-item ${isGroupActive(['/settings', '/setup']) ? 'active' : ''}`} onClick={() => openFromRail('settings')} title={t('settings')} data-k-label={t('settings')}>
              <FiSettings className="nav-icon" />
            </div>
          )}
          {!collapsed && isAllAccess() && (
            <>
              <div className={`nav-group-header ${isGroupActive(['/settings']) ? 'active' : ''}`} onClick={() => toggleGroup('settings')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <FiSettings className="nav-icon" />
                  <span>{t('settings')}</span>
                </div>
                <FiChevronDown className={`chevron ${openGroups.settings ? 'open' : ''}`} />
              </div>
              {openGroups.settings && (
                <div className="nav-children">
                  <div className={`nav-item ${isActive('/settings/profile') ? 'active' : ''}`} onClick={() => navigate('/settings/profile')}>
                    <FiUser className="nav-icon" /> <span>{t('profile')}</span>
                  </div>
                  {/* v1.8.29 + v1.8.37 — passcode gate via in-app modal
                      (window.prompt is silently blocked by Electron, so
                      the click used to do nothing). */}
                  <div className={`nav-item ${isActive('/settings/system') ? 'active' : ''}`} onClick={() => openPasscodeGate('/settings/system', 'System Settings')}>
                    <FiSliders className="nav-icon" /> <span>System Settings</span>
                  </div>
                  {user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/settings/users') ? 'active' : ''}`} onClick={() => navigate('/settings/users')}>
                      <FiUsers className="nav-icon" /> <span>{t('users')}</span>
                    </div>
                  )}
                  {SHOW_ZRA && user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/settings/zra') ? 'active' : ''}`} onClick={() => navigate('/settings/zra')}>
                      <FiFileText className="nav-icon" /> <span>ZRA Smart Invoice</span>
                    </div>
                  )}
                  {user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/settings/backups') ? 'active' : ''}`} onClick={() => navigate('/settings/backups')}>
                      <FiHardDrive className="nav-icon" /> <span>Backups</span>
                    </div>
                  )}
                  {user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/settings/audit-log') ? 'active' : ''}`} onClick={() => navigate('/settings/audit-log')}>
                      <FiFileText className="nav-icon" /> <span>Audit Log</span>
                    </div>
                  )}
                  {user?.role === 'Administrator' && (
                    <div className={`nav-item ${isActive('/setup') ? 'active' : ''}`} onClick={() => openPasscodeGate('/setup', 'Cloud Sync')}>
                      <FiCloud className="nav-icon" /> <span>Cloud Sync</span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </nav>

        {/* Sidebar Footer */}
        {!collapsed && (
          <div className="sidebar-footer">
            <div className="user-info">
              <div className="user-avatar">{initials}</div>
              <div className="user-details">
                <h4>{user?.firstName} {user?.lastName}</h4>
                <p>{user?.role}</p>
              </div>
            </div>
            {/* 2026-09-13 — every user can change their own password here. */}
            <button className="logout-btn" onClick={() => setShowChangePassword(true)}>
              <FiLock /> Change password
            </button>
            <button className="logout-btn" onClick={() => { logout(); navigate('/login'); }}>
              <FiLogOut /> {t('logout')}
            </button>
            <p style={{ fontSize: 10, color: '#94a3b8', textAlign: 'center', marginTop: 4 }}>v{version}</p>
          </div>
        )}
        {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
      </div>

      {/* Main Content */}
      <div className="main-content">
        {/* HQ sea-teal stripe — unmistakable "you are in HQ mode" cue. Only
            rendered on the bare keletezm.com host; branch subdomains never
            show it. Thin 3px bar so it doesn't steal real estate. */}
        {hq && (
          <div style={{
            height: 3,
            background: 'linear-gradient(90deg, #164E63 0%, #0E7490 50%, #164E63 100%)',
            boxShadow: '0 1px 4px rgba(14,116,144,0.4)',
          }} />
        )}
        {/* Top Header */}
        <div className="top-header">
          <div className="top-header-left">
            <button className="sidebar-toggle k-burger" onClick={() => isPhoneViewport() ? setMobileOpen(o => !o) : setCollapsed(!collapsed)} style={{ marginRight: 8, color: '#334155' }}
              aria-label={mobileOpen ? 'Close menu' : (collapsed ? 'Show the full menu' : 'Menu: show icons only')}
              aria-expanded={isPhoneViewport() ? mobileOpen : !collapsed}
              title={collapsed ? 'Show the full menu' : 'Icons only'}>
              {mobileOpen ? <FiX /> : <FiMenu />}
            </button>
            <h2>{pageTitle()}</h2>
            {hq && hqBranchList.length > 0 && (
              <label className="k-viewbranch">
                <span>View</span>
                <select value={currentHqBranch || ''} onChange={e => viewBranch(e.target.value)} aria-label="View a branch's books">
                  <option value="">Head office</option>
                  {hqBranchList.map(b => (
                    <option key={b.slug} value={b.slug}>{b.name || b.slug}{b.business_type ? ` · ${String(b.business_type).toLowerCase() === 'grocery' ? 'shop' : 'fuel station'}` : ''}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="top-header-right">
            <div ref={searchRef} style={{ position: 'relative' }}>
              <div className="search-bar">
                <FiSearch style={{ color: '#64748b' }} />
                <input
                  type="text"
                  placeholder={t('search')}
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onFocus={() => searchResults.length > 0 && setSearchOpen(true)}
                />
              </div>
              {searchOpen && (
                <div style={{ position: 'absolute', top: '110%', left: 0, right: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', zIndex: 1000, overflow: 'hidden', minWidth: 280 }}>
                  {searchResults.map((r, i) => (
                    <div
                      key={i}
                      onClick={() => handleSearchSelect(r.path)}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', cursor: 'pointer', borderBottom: i < searchResults.length - 1 ? '1px solid #f1f5f9' : 'none' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                      onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                    >
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: `${typeColor(r.type)}18`, color: typeColor(r.type), minWidth: 56, textAlign: 'center', flex: '0 0 auto' }}>{r.type}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {/* A note can be a sentence, so it wraps to two lines
                            and stops rather than pushing the row wider. */}
                        <div style={{ fontSize: 14, fontWeight: 500, color: '#0f172a',
                                      display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                                      overflow: 'hidden' }}>{r.label}</div>
                        {r.sub && <div style={{ fontSize: 12, color: '#64748b' }}>{r.sub}</div>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {/* Refresh Page — remounts the current route (via Outlet key bump)
                so its useEffects re-run and the page re-fetches the latest
                data. Lighter than window.location.reload(): no full app reboot,
                no token loss, no deep-path 404 on Electron. */}
            <button
              onClick={() => setRefreshKey(k => k + 1)}
              title="Refresh page (show latest data)"
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: 36, height: 36, padding: 0,
                border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff',
                cursor: 'pointer', color: '#334155',
              }}
              onMouseEnter={e => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.color = '#1e293b'; }}
              onMouseLeave={e => { e.currentTarget.style.background = '#fff'; e.currentTarget.style.color = '#334155'; }}
            >
              <FiRefreshCw size={16} />
            </button>

            {/* Language Selector */}
            <div ref={langRef} style={{ position: 'relative' }}>
              <button
                onClick={() => setShowLangMenu(p => !p)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 500, color: '#334155' }}
              >
                <FiGlobe size={15} style={{ color: '#64748b' }} />
                <span>{currentLang.flag}</span>
                <span>{currentLang.label}</span>
                <FiChevronDown size={13} style={{ color: '#64748b' }} />
              </button>
              {showLangMenu && (
                <div style={{ position: 'absolute', top: '110%', right: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', zIndex: 999, minWidth: 160, overflow: 'hidden' }}>
                  {LANGUAGES.map(lang => (
                    <div
                      key={lang.code}
                      onClick={() => handleLangSelect(lang.code)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px',
                        cursor: 'pointer', fontSize: 13, fontWeight: language === lang.code ? 600 : 400,
                        background: language === lang.code ? '#f0f9ff' : '#fff',
                        color: language === lang.code ? '#2563eb' : '#334155',
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = language === lang.code ? '#f0f9ff' : '#f8fafc'}
                      onMouseLeave={e => e.currentTarget.style.background = language === lang.code ? '#f0f9ff' : '#fff'}
                    >
                      <span style={{ fontSize: 18 }}>{lang.flag}</span>
                      <span>{lang.label}</span>
                      {language === lang.code && <span style={{ marginLeft: 'auto', color: '#2563eb' }}>✓</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="hide-on-mobile"><SyncStatus /></div>

            {/* 2026-09-14 — the bell was a fixed "2". It now shows unread
                messages and opens Messages. */}
            <button className="notification-btn hide-on-mobile" onClick={() => navigate('/messages')}
              title={chatUnread ? `${chatUnread} unread message${chatUnread === 1 ? '' : 's'}` : 'Messages'}>
              <FiBell />
              {chatUnread > 0 && <span className="notification-badge">{chatUnread > 99 ? '99+' : chatUnread}</span>}
            </button>
            <div className="date-display hide-on-mobile">
              <div style={{ fontWeight: 700 }}>{dateStr}</div>
              <div style={{ fontWeight: 700 }}>{timeStr}</div>
            </div>
          </div>
        </div>

        {/* Page Content - rendered by child routes */}
        {/* 2026-12-26 — banner also shows after an HQ → Branch handoff. On a
            branch host the viaHqHandoff flag in the session identifies the
            operator as coming from HQ, so they get the Return-to-HQ shortcut.
            A branch staff member who signed in directly at the branch sees
            nothing — they never came from HQ. */}
        {(viewedBranch || user?.viaHqHandoff) && (
          <div className={`k-viewing is-${viewedBranch ? kind : 'branch'}`} role="status"
               style={!viewedBranch ? { background: '#b45309', color: '#fff' } : undefined}>
            <span>
              <b>Viewing {viewedBranch ? (viewedBranch.name || viewedBranch.slug)
                                       : (typeof window !== 'undefined' ? window.location.hostname.split('.')[0] : 'branch')}</b>
              {viewedBranch ? ` (${kind === 'shop' ? 'shop' : 'fuel station'}) · every screen shows this branch's books`
                            : ' — every action applies to this branch (signed in from HQ)'}
            </span>
            <button type="button" onClick={() => viewBranch('')}>Back to HQ</button>
          </div>
        )}
        {/* 2027-01-01 — Shop shift banner. Styled like the "Viewing" bar so
            it sits consistently across every screen. Shown only when the
            signed-in user has an open shop shift; on a closed-shift state
            the Cash Report page shows its own Open Shift call-to-action. */}
        {shopShift && (
          <div className="k-viewing is-shop" role="status"
               style={{ background: '#166534', color: '#fff' }}>
            <span>
              <b>Shift #{shopShift.id}</b>
              {' · '}{user?.firstName || ''} {user?.lastName || ''}
              {' · '}opened {String(shopShift.opened_at || '').slice(11, 16)}
            </span>
          </div>
        )}
        {/* 2026-12-09 — a saved link to a fuel screen, opened at a shop or at HQ,
            says so instead of showing an empty forecourt. */}
        {location.pathname.startsWith('/fuel/') && kind !== 'fuel' ? (
          <div className="page-content" role="status">
            <div className="k-sup-empty" style={{ textAlign: 'left', maxWidth: 560 }}>
              <h2 style={{ margin: '0 0 6px' }}>No fuel screens here</h2>
              <p style={{ margin: 0 }}>This is {kind === 'hq' ? 'head office' : 'a shop'}. Fuel screens open at a fuel station.</p>
              <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => navigate('/dashboard')}>Go to the Dashboard</button>
            </div>
          </div>
        ) : (
          <Outlet key={refreshKey} />
        )}
      </div>

      {/* 2026-09-14 — new message pop-up (see the Messages notifications effect). */}
      {chatToast && (
        <div role="status" aria-live="polite"
          onClick={() => { const id = chatToast.conversation_id; setChatToast(null); navigate(`/messages?c=${id}`); }}
          style={{ position: 'fixed', right: 18, bottom: 18, zIndex: 4000, width: 330, maxWidth: 'calc(100vw - 36px)',
                   background: '#fff', border: '1px solid #e2e8f0', borderLeft: '4px solid #13306b', borderRadius: 12,
                   boxShadow: '0 12px 30px rgba(15,23,42,0.18)', padding: '12px 14px', cursor: 'pointer',
                   display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <FiMessageSquare style={{ color: '#13306b', marginTop: 3, flex: '0 0 auto' }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
              {chatToast.from}
              <span style={{ fontWeight: 400, color: '#64748b' }}> · {chatToast.group || chatToast.place}</span>
            </div>
            <div style={{ fontSize: 13, color: '#334155', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {chatToast.preview}
            </div>
          </div>
          <button type="button" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); setChatToast(null); }}
            style={{ border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 0 }}>
            ×
          </button>
        </div>
      )}

      {/* 2026-09-18 — the depot's expense waiting for (or answered by) HQ.
          Bottom-left, so it never sits on top of the stock notice. */}
      {!hq && expenseReq && (() => {
        const st = String(expenseReq.status || '').toLowerCase();
        const amt = `K${(parseFloat(expenseReq.amount) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const meta = st === 'approved'
          ? { bg: '#dcfce7', line: '#15803d', ink: '#14532d', title: 'Expense approved by HQ', text: `${amt} · ${expenseReq.category || 'Expense'} — tap to save the voucher` }
          : st === 'rejected'
          ? { bg: '#fff1f2', line: '#b91c1c', ink: '#7f1d1d', title: 'Expense rejected by HQ', text: `${amt} · ${expenseReq.rejection_reason || 'No reason given'}` }
          : { bg: '#fef2f2', line: '#dc2626', ink: '#991b1b', title: 'Waiting for HQ approval', text: `${amt} · ${expenseReq.category || 'Expense'} — no other expense until this is answered` };
        const clear = async (e) => {
          e.stopPropagation();
          if (st === 'pending' && !window.confirm('Withdraw this request? The voucher will not be saved.')) return;
          try { await cancelExpenseRequest(expenseReq.sync_id); } catch (_) { /* already gone */ }
          setExpenseReq(null);
          window.dispatchEvent(new Event('pv:refresh'));
        };
        return (
          <div role="status" aria-live="polite"
            style={{ position: 'fixed', left: 18, bottom: 18, zIndex: 4000, width: 320, maxWidth: 'calc(100vw - 36px)' }}>
            {/* 2026-09-21 — back to the screen it was raised on. An expense
                raised on the Cash Report was approved and then opened on the
                Payment Voucher page, which is not where the cashier was
                working and not where the voucher belongs. A request carrying
                a cashier came from that cashier's Cash Report, so it goes
                back there, on its own date. Anything else is a plain voucher
                and still opens on the Payment Voucher page. */}
            <div onClick={() => {
              if (st !== 'approved') return;
              const cashierId = parseInt(expenseReq.cashier_id) || 0;
              navigate(cashierId > 0
                ? `/pos/cash-report?req=${expenseReq.sync_id}&date=${expenseReq.date || ''}&cashier=${cashierId}`
                : `/accounting/payment-vouchers?req=${expenseReq.sync_id}`);
            }}
              style={{ background: meta.bg, border: '1px solid #e2e8f0', borderLeft: `4px solid ${meta.line}`, borderRadius: 12,
                       boxShadow: '0 12px 30px rgba(15,23,42,0.18)', padding: '12px 14px',
                       cursor: st === 'approved' ? 'pointer' : 'default', display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <FiCreditCard style={{ color: meta.line, marginTop: 3, flex: '0 0 auto' }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: meta.ink }}>{meta.title}</div>
                <div style={{ fontSize: 12.5, color: '#334155', marginTop: 2 }}>{meta.text}</div>
              </div>
              {st !== 'approved' && (
                <button type="button" aria-label="Dismiss" onClick={clear}
                  style={{ border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 0 }}>
                  ×
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* 2026-09-15 — incoming stock / inter-branch transfer notice. The big
          dark one (like the POS change screen) when the cashier is free; the
          small corner card while they are mid-sale, or after "Later". */}
      {(() => {
        const { stock, transfers, grns = [], damages = [], variances = [], fuel = [] } = incoming;
        // 2026-09-19 — the same notice now serves HQ, for the other direction:
        // deliveries a depot has confirmed, waiting to be turned into a GRN.
        // 2026-12-24 — HQ also sees pending damages and open transfer variances;
        // branches get a separate fuel-delivery notice for HQ POs with fuel lines.
        if (noticePhase === 'none' || (!stock.length && !transfers.length && !grns.length && !damages.length && !variances.length && !fuel.length)) return null;
        const showBig = noticePhase === 'big' && !posBusy;
        const showCorner = !showBig && !cornerClosed;
        const fmtDate = (s) => {
          if (!s) return '';
          const d = new Date(String(s).length > 10 ? String(s).replace(' ', 'T') + 'Z' : s);
          return isNaN(d) ? String(s) : d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
        };
        const rows = [
          ...stock.map((p) => ({ key: `p${p.id}`, kind: 'stock', ref: p.purchase_number,
            from: p.supplier_name ? `HQ · ${p.supplier_name}` : 'HQ',
            items: `${p.lines} item${Number(p.lines) === 1 ? '' : 's'}`, date: fmtDate(p.date) })),
          ...fuel.map((p) => ({ key: `f${p.id}`, kind: 'fuel', ref: p.purchase_number,
            from: p.supplier_name ? `HQ · ${p.supplier_name}` : 'HQ',
            items: `${p.lines} fuel line${Number(p.lines) === 1 ? '' : 's'}`, date: fmtDate(p.date) })),
          ...transfers.map((t) => ({ key: `t${t.id}`, kind: 'transfer', ref: t.transfer_number,
            from: t.from_name || t.from_slug,
            items: `${t.total_items} item${Number(t.total_items) === 1 ? '' : 's'}`, date: fmtDate(t.created_at) })),
          ...grns.map((g) => ({ key: `g${g.id}-${g.slug}`, kind: 'grn', ref: g.purchase_number,
            from: g.branch_name || g.slug,
            items: `${g.lines} line${Number(g.lines) === 1 ? '' : 's'}`, date: fmtDate(g.confirmed_at || g.date) })),
          ...damages.map((d) => ({ key: `d${d.slug}-${d.id}`, kind: 'damage', ref: d.return_number || `#${d.id}`,
            from: d.branch_name || d.slug,
            items: d.reason || 'damage', date: fmtDate(d.created_at) })),
          ...variances.map((v) => ({ key: `v${v.transfer_sync_id}`, kind: 'variance', ref: v.transfer_number,
            from: `${v.from_name || v.from_slug} → ${v.to_name || v.to_slug}`,
            items: `${v.lines} line${Number(v.lines) === 1 ? '' : 's'}`, date: fmtDate(v.created_at) })),
        ];
        const openPath = (path) => { setNoticePhase('later'); navigate(path); };
        const title = hq
          ? 'HQ actions waiting'
          : (stock.length && transfers.length ? 'Stock waiting to be received'
            : stock.length ? 'Incoming stock' : 'Stock transfer');
        const shown = rows.slice(0, 3);
        const more = rows.length - shown.length;

        if (showBig) {
          return (
            <div role="alertdialog" aria-modal="true" aria-label={title}
              style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 5000,
                       display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <div style={{ background: '#fff', borderRadius: 16, padding: '28px 26px', width: 'min(440px, 100%)',
                            maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.3)', textAlign: 'center' }}>
                <img src={keleteLogo} alt="Kelete"
                  style={{ display: 'block', width: 64, height: 64, objectFit: 'contain', margin: '0 auto 10px' }} />
                <div style={{ fontSize: 13, color: '#64748b', letterSpacing: 1, textTransform: 'uppercase' }}>{title}</div>
                <div style={{ fontSize: 44, fontWeight: 800, color: '#15803d', lineHeight: 1.1, margin: '4px 0 2px' }}>{rows.length}</div>
                <div style={{ fontSize: 14, color: '#334155', marginBottom: 16 }}>
                  {hq ? 'waiting on HQ' : 'waiting to be received at this depot'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, textAlign: 'left', marginBottom: 18 }}>
                  {shown.map((r) => (
                    <div key={r.key} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px', background: '#f8fafc' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13 }}>
                        <span style={{ fontWeight: 700, color: '#0f172a' }}>{r.kind === 'stock' ? 'From HQ' : r.kind === 'fuel' ? 'Fuel delivery' : r.kind === 'grn' ? 'Confirmed' : r.kind === 'damage' ? 'Damage' : r.kind === 'variance' ? 'Variance' : 'Transfer'} · {r.ref}</span>
                        <span style={{ color: '#64748b', whiteSpace: 'nowrap' }}>{r.date}</span>
                      </div>
                      <div style={{ fontSize: 13, color: '#334155', marginTop: 2 }}>
                        {r.kind === 'stock' ? r.from : r.kind === 'fuel' ? r.from : r.kind === 'variance' ? r.from : `From ${r.from}`} · {r.items}
                      </div>
                    </div>
                  ))}
                  {more > 0 && <div style={{ fontSize: 13, color: '#64748b', textAlign: 'center' }}>+{more} more</div>}
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => { setNoticePhase('later'); setCornerClosed(false); }}
                    style={{ flex: '1 1 120px', padding: '12px 16px', borderRadius: 10, border: '1.5px solid #cbd5e1', background: '#fff',
                             color: '#334155', fontSize: 15, fontWeight: 600, cursor: 'pointer' }}>
                    Later
                  </button>
                  {transfers.length > 0 && (
                    <button type="button" autoFocus onClick={() => openPath('/stock/transfers?tab=incoming')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#16a34a',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open transfers
                    </button>
                  )}
                  {grns.length > 0 && (
                    <button type="button" autoFocus onClick={() => openPath('/hq/confirm-grn')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#16a34a',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open Generate GRN
                    </button>
                  )}
                  {stock.length > 0 && (
                    <button type="button" autoFocus={!transfers.length} onClick={() => openPath('/stock/incoming')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#16a34a',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open incoming stock
                    </button>
                  )}
                  {fuel.length > 0 && (
                    <button type="button" autoFocus={!transfers.length && !stock.length} onClick={() => openPath('/fuel/deliveries')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#1d4ed8',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open fuel deliveries
                    </button>
                  )}
                  {damages.length > 0 && (
                    <button type="button" onClick={() => openPath('/hq/confirm-damages')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#dc2626',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open damages
                    </button>
                  )}
                  {variances.length > 0 && (
                    <button type="button" onClick={() => openPath('/hq/variances')}
                      style={{ flex: '1 1 150px', padding: '12px 16px', borderRadius: 10, border: 'none', background: '#b45309',
                               color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
                      Open variances
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        }
        if (!showCorner) return null;
        return (
          <div role="status" aria-live="polite" ref={cardRef}
            onPointerDown={startCardDrag} onPointerMove={onCardDrag}
            onPointerUp={endCardDrag} onPointerCancel={endCardDrag}
            // 2026-09-18 — draggable: at bottom-right it covers Pay on the POS
            // screen. Once moved it stays where the cashier left it on this
            // till. touchAction none so a drag on a touch screen moves the card
            // instead of scrolling the page under it.
            style={cardPos
              ? { position: 'fixed', left: cardPos.x, top: cardPos.y, zIndex: 4000, width: 330,
                  maxWidth: 'calc(100vw - 36px)', display: 'grid', gap: 8,
                  cursor: 'grab', touchAction: 'none' }
              : { position: 'fixed', right: 18, bottom: chatToast ? 104 : 18, zIndex: 4000, width: 330,
                  maxWidth: 'calc(100vw - 36px)', display: 'grid', gap: 8,
                  cursor: 'grab', touchAction: 'none' }}>
            {[
              stock.length > 0 && { path: '/stock/incoming', title: 'Incoming stock from HQ',
                text: `${stock.length} deliver${stock.length === 1 ? 'y' : 'ies'} waiting to be received` },
              fuel.length > 0 && { path: '/fuel/deliveries', title: 'Fuel delivery from HQ',
                text: `${fuel.length} deliver${fuel.length === 1 ? 'y' : 'ies'} waiting to be received`, accent: '#1d4ed8' },
              transfers.length > 0 && { path: '/stock/transfers?tab=incoming', title: 'Inter-branch transfer',
                text: `${transfers.length} transfer${transfers.length === 1 ? '' : 's'} waiting to be received` },
              // 2026-09-19 — HQ's card: a depot has confirmed a delivery and
              // it needs turning into a GRN before there is any payable.
              grns.length > 0 && { path: '/hq/confirm-grn', title: 'Delivery confirmed by a depot',
                text: `${grns.length} waiting to become a GRN` },
              // 2026-12-24 — damages + variances also surface as HQ cards.
              damages.length > 0 && { path: '/hq/confirm-damages', title: 'Damages reported by a depot',
                text: `${damages.length} waiting to be confirmed`, accent: '#dc2626' },
              variances.length > 0 && { path: '/hq/variances', title: 'Transfer variance',
                text: `${variances.length} open to review`, accent: '#b45309' },
            ].filter(Boolean).map((a) => (
              <div key={a.path} title="Drag to move"
                // A drag that ends on the card must not also open the page.
                onClick={() => { if (movedRef.current) { movedRef.current = false; return; } openPath(a.path); }}
                style={{ background: '#fff', border: '1px solid #e2e8f0', borderLeft: `4px solid ${a.accent || '#15803d'}`, borderRadius: 12,
                         boxShadow: '0 12px 30px rgba(15,23,42,0.18)', padding: '12px 14px', cursor: 'pointer',
                         display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                {a.path === '/stock/transfers?tab=incoming'
                  ? <FiTruck style={{ color: a.accent || '#15803d', marginTop: 3, flex: '0 0 auto' }} />
                  : (a.path === '/hq/confirm-damages' || a.path === '/hq/variances')
                    ? <FiAlertTriangle style={{ color: a.accent || '#15803d', marginTop: 3, flex: '0 0 auto' }} />
                    : a.path === '/fuel/deliveries'
                      ? <FiDownload style={{ color: a.accent || '#15803d', marginTop: 3, flex: '0 0 auto' }} />
                      : <FiInbox style={{ color: a.accent || '#15803d', marginTop: 3, flex: '0 0 auto' }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{a.title}</div>
                  <div style={{ fontSize: 13, color: '#334155', marginTop: 2 }}>{a.text}</div>
                </div>
                <button type="button" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); setCornerClosed(true); }}
                  style={{ border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 0 }}>
                  ×
                </button>
              </div>
            ))}
          </div>
        );
      })()}

      {/* v1.8.37 — in-app passcode modal. Replaces window.prompt which
          Electron silently blocks. Renders only when passcodeGate state
          is non-null (set by openPasscodeGate on a gated nav click). */}
      {passcodeGate && (
        <div onClick={() => setPasscodeGate(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 99999 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ width: 360, maxWidth: '92vw', background: '#fff', borderRadius: 14, padding: 22, boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>{passcodeGate.label}</div>
            <div style={{ fontSize: 12, color: '#64748b', marginBottom: 16 }}>Enter the admin passcode to continue.</div>
            <input
              type="password" autoFocus
              value={passcodeGate.value}
              onChange={e => setPasscodeGate(prev => ({ ...prev, value: e.target.value, error: '' }))}
              onKeyDown={e => { if (e.key === 'Enter') submitPasscode(); if (e.key === 'Escape') setPasscodeGate(null); }}
              placeholder="Passcode"
              style={{ width: '100%', padding: '12px 14px', borderRadius: 10, border: passcodeGate.error ? '2px solid #ef4444' : '1.5px solid #cbd5e1', fontSize: 16, letterSpacing: 4, textAlign: 'center', fontFamily: 'var(--k-font-mono)', outline: 'none', boxSizing: 'border-box' }}
            />
            {passcodeGate.error && (
              <div style={{ color: '#dc2626', fontSize: 12, marginTop: 6, fontWeight: 600 }}>{passcodeGate.error}</div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button onClick={() => setPasscodeGate(null)}
                style={{ flex: 1, padding: '10px 16px', borderRadius: 10, border: '1.5px solid #e2e8f0', background: '#fff', color: '#334155', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={submitPasscode}
                style={{ flex: 1, padding: '10px 16px', borderRadius: 10, border: 'none', background: '#1d4ed8', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Continue</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Tiny red pill rendered to the right of a sidebar entry when there's
// pending work. Numbers >99 collapse to "99+" so the pill stays compact.
// 2026-09-14 — a short two-note chime for a new message, made with Web Audio
// so there is no sound file to ship. Silently does nothing where audio is
// blocked (a browser that has not seen a click on the page yet).
function playChatSound() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [[880, 0], [1320, 0.13]].forEach(([freq, at]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.18, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.26);
    });
    setTimeout(() => { try { ctx.close(); } catch (_) { /* already closed */ } }, 900);
  } catch (_) { /* no sound available */ }
}

function SidebarBadge({ n }) {
  const label = n > 99 ? '99+' : String(n);
  return (
    <span style={{
      marginLeft: 'auto',
      background: '#dc2626', color: '#fff',
      fontSize: 10, fontWeight: 800,
      minWidth: 18, height: 18, padding: '0 5px',
      borderRadius: 9, display: 'inline-flex',
      alignItems: 'center', justifyContent: 'center',
      lineHeight: 1,
    }}>{label}</span>
  );
}

export default Layout;
