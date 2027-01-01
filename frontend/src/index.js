import React from 'react';
import ReactDOM from 'react-dom/client';
// Inter is bundled (no Google Fonts call): offline tills look the same as the web.
import '@fontsource/inter/latin-300.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-800.css';
import './index.css';
import './ux/kelete-ux.css'; // UX-1 shared styles (k- classes, focus rings, small-screen rules)
import './mobile.css'; // 2027-01-01 — Capacitor APK safety-net layer (loads LAST so it wins)
import './i18n'; // init i18next before App mounts so t() works on first render
import App from './App';
import api from './services/api';
// 2027-01-01 — ActivityBar (the fuel-car overlay that slid across the top
// during every request) was kept in RAM across every page and animated
// continuously on slow requests. Removed to keep the shell light on low-RAM
// devices; requests that really take long show their own loader.
// import ActivityBar from './ux/ActivityBar';
// import { installActivity, listenForIntent } from './ux/activity';
import installForceUppercase from './utils/forceUppercase';
import { installZambiaTime } from './utils/zambiaTime';

// 2026-12-16 — every date and time on screen and on printouts is Zambian
// time (utils/zambiaTime.js), whatever time zone this device is set to.
// First, before any screen formats a date.
installZambiaTime();

// 2026-09-16 — every text box types in capital letters (utils/forceUppercase.js).
installForceUppercase();

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
