/* Dottie's Learning Worlds: shared family-account helpers.
   Talks to this site's own API (functions/api), which stores accounts and progress in Cloudflare D1. */
(function () {
  // The API exists only when the site is served by Cloudflare (or `wrangler pages dev`), not when a file is opened directly.
  const served = /^https?:$/.test(location.protocol);
  const hashPin = p => { let h = 5381; for (const c of 'dottie:' + p) h = ((h << 5) + h + c.charCodeAt(0)) | 0; return String(h); };
  const home = () => location.origin + location.pathname.replace(/(little|discovery)\/(index\.html)?$/, '').replace(/index\.html$/, '');
  const base = home() + 'api/';

  async function api(path, method = 'GET', data) {
    const opt = { method, credentials: 'same-origin', headers: {} };
    if (data !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(data); }
    let res;
    try { res = await fetch(base + path, opt); }
    catch (e) { const err = new Error('Could not reach the website. Check your internet connection and try again.'); err.code = 'offline'; throw err; }
    let out = null;
    try { out = await res.json(); } catch (e) {}
    if (!res.ok || (out === null && res.status !== 200)) {
      const err = new Error((out && out.error) || 'The family account service is not available.');
      err.code = (out && out.code) || (res.status === 404 || res.status === 405 ? 'setup' : 'http'); err.status = res.status;
      throw err;
    }
    return out;
  }
  // Supabase-style result for the sign-in screens: { data, error }.
  const wrap = p => p.then(data => ({ data, error: null }), error => ({ data: null, error }));

  let cached;  // the signed-in session, fetched once per page
  window.Family = {
    ready: served, hashPin, home, api,
    async session(fresh) {
      if (!served) return null;
      if (fresh || cached === undefined) { const r = await api('session'); cached = r.user ? { user: r.user } : null; }
      return cached;
    },
    async user() { const s = await this.session(); return s ? s.user : null; },
    signUp: (email, password) => wrap(api('signup', 'POST', { email, password }).then(r => { cached = { user: r.user }; return { session: cached, recoveryCode: r.recoveryCode }; })),
    signIn: (email, password) => wrap(api('signin', 'POST', { email, password }).then(r => { cached = { user: r.user }; return { session: cached }; })),
    signOut: () => api('signout', 'POST', {}).finally(() => { cached = null; }),
    recover: (email, code, password) => wrap(api('recover', 'POST', { email, code, password }).then(r => { cached = { user: r.user }; return { session: cached, recoveryCode: r.recoveryCode }; })),
    newRecoveryCode: password => wrap(api('recovery-code', 'POST', { password })),
    children: () => api('children'),
    child: id => api('children/' + encodeURIComponent(id)),
    addChild: (name, game) => api('children', 'POST', { name, game }),
    renameChild: async (id, name) => { await api('children/' + encodeURIComponent(id), 'PATCH', { name }); },
    deleteChild: async id => { await api('children/' + encodeURIComponent(id), 'DELETE'); },
    saveProgress: async (id, progress) => { await api('children/' + encodeURIComponent(id), 'PATCH', { progress }); },
    async pinHash() { const u = await this.user(); return (u && u.user_metadata && u.user_metadata.pin_hash) || ''; },
    async setPinHash(h) {
      await api('pin', 'PUT', { pin_hash: h || '' });
      if (cached && cached.user) cached.user.user_metadata = { ...(cached.user.user_metadata || {}), pin_hash: h || '' };
    }
  };
})();
