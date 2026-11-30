// Load a screen only when it is first opened (React.lazy), so the start-up
// download is smaller on slow station connections.
//
// After a deploy, a browser tab that is still open asks for the OLD screen
// files, which are gone (their names change with every build). Instead of a
// blank screen, reload once to pick up the new version. The flag stops a
// reload loop if the file really cannot be fetched (e.g. the network is down).
import { lazy } from 'react';

const FLAG = 'kelete.chunkReloadAt';

export default function lazyPage(load) {
  return lazy(() => load().then(
    (mod) => { try { sessionStorage.removeItem(FLAG); } catch (_) { /* private mode */ } return mod; },
    (err) => {
      const isChunk = /Loading chunk|ChunkLoadError|Loading CSS chunk|dynamically imported module/i.test(String(err && (err.name + ' ' + err.message)));
      let last = 0;
      try { last = Number(sessionStorage.getItem(FLAG) || 0); } catch (_) { /* private mode */ }
      if (isChunk && Date.now() - last > 30000) {
        try { sessionStorage.setItem(FLAG, String(Date.now())); } catch (_) { /* private mode */ }
        window.location.reload();
        return new Promise(() => {}); // the page is reloading
      }
      throw err;
    },
  ));
}
