/* Fako Watch – admin authentication (Supabase email auth).
   Load order on every page: supabase-js, auth-config.js, then this file.
   Protected pages call FakoAuth.requireSession() before mounting the UI. */
(function () {
  'use strict';
  var cfg = window.FAKO_AUTH_CONFIG || {};
  var LOGIN_PAGE = 'login.html';
  var HOME_PAGE = 'index.html';
  var NEVER = new Promise(function () {});

  var client = null;
  var session = null;
  var redirecting = false;

  function hashParams() { return new URLSearchParams(location.hash.replace(/^#/, '')); }
  function isLoginPage() { return /(^|\/)login(\.html)?$/.test(location.pathname); }

  // Pages are served as /inbox on Vercel (clean URLs) and as /inbox.html locally.
  function currentPage() {
    var name = location.pathname.split('/').pop() || HOME_PAGE;
    return name + location.search;
  }

  // Only allow plain page names (e.g. "inbox.html", "events?id=3") as a return target.
  function safeNext(value) {
    return value && /^[a-z][a-z0-9-]*(\.html)?(\?[^#]*)?$/i.test(value) && !/^login(\.html)?/i.test(value) ? value : HOME_PAGE;
  }

  function redirect(url) {
    redirecting = true;
    location.replace(url);
    return NEVER;
  }

  function goToLogin() {
    return redirect(LOGIN_PAGE + '?next=' + encodeURIComponent(currentPage()));
  }

  // Invite and password-reset links land on the Site URL with tokens in the hash.
  // Send them to the login page, which finishes them, before anything consumes the hash.
  (function forwardEmailLinks() {
    if (isLoginPage()) return;
    var p = hashParams();
    var type = p.get('type');
    if (type === 'invite' || type === 'recovery' || p.has('error_description')) {
      redirect(LOGIN_PAGE + location.hash);
    }
  })();

  function storageKey() {
    try { return 'sb-' + new URL(cfg.url).hostname.split('.')[0] + '-auth-token'; } catch (e) { return null; }
  }

  function getClient() {
    if (client) return client;
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      throw new Error('The sign-in library did not load. Check your connection and reload the page.');
    }
    if (!cfg.url || !cfg.publishableKey) {
      throw new Error('Sign-in is not configured (assets/auth-config.js).');
    }
    client = window.supabase.createClient(cfg.url, cfg.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    return client;
  }

  function showFatal(message) {
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'font-family: Inter, system-ui, sans-serif; max-width: 520px; margin: 15vh auto; padding: 24px; ' +
      'background: #FFFFFF; border: 1px solid #EFE4DA; border-radius: 20px; color: #2A1D17; font-size: 15px; line-height: 1.5';
    box.innerHTML = '<strong style="display:block;font-size:18px;margin-bottom:6px">Fako Watch admin is unavailable</strong>';
    box.appendChild(document.createTextNode(message));
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Reload';
    retry.style.cssText = 'display:block;margin-top:16px;min-height:44px;padding:0 18px;border:0;border-radius:12px;background:#C9480E;color:#FFFFFF;font:inherit;font-weight:700;cursor:pointer';
    retry.onclick = function () { location.reload(); };
    box.appendChild(retry);
    var host = document.getElementById('app') || document.body;
    host.innerHTML = '';
    host.appendChild(box);
  }

  // Resolves with the session when someone is signed in; otherwise sends them to the login page.
  function requireSession() {
    if (redirecting) return NEVER;
    var c;
    try { c = getClient(); } catch (e) { showFatal(e.message); return NEVER; }
    return c.auth.getSession().then(function (res) {
      session = res && res.data ? res.data.session : null;
      if (!session) return goToLogin();
      c.auth.onAuthStateChange(function (event, s) {
        if (event === 'SIGNED_OUT' || !s) { if (!redirecting) goToLogin(); return; }
        session = s;
      });
      return session;
    }, function () { return goToLogin(); });
  }

  function signOut() {
    var c;
    try { c = getClient(); } catch (e) { return redirect(LOGIN_PAGE); }
    redirecting = true;
    return c.auth.signOut().catch(function () {}).then(function () {
      // If the network call failed, still forget the session on this device.
      var key = storageKey();
      try { if (key) localStorage.removeItem(key); } catch (e) {}
      location.replace(LOGIN_PAGE + '?signedout=1');
    });
  }

  function email() { return session && session.user ? session.user.email || '' : ''; }

  function initials() {
    var local = email().split('@')[0] || '';
    var parts = local.split(/[._\-+]+/).filter(Boolean);
    var out = parts.length > 1 ? parts[0][0] + parts[1][0] : local.slice(0, 2);
    return (out || '?').toUpperCase();
  }

  window.FakoAuth = {
    client: getClient,
    requireSession: requireSession,
    signOut: signOut,
    email: email,
    initials: initials,
    safeNext: safeNext,
    hashParams: hashParams,
    LOGIN_PAGE: LOGIN_PAGE,
    HOME_PAGE: HOME_PAGE
  };
})();
