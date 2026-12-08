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

  // Roles that may use the dashboard (app_metadata.role, set by an admin in Settings or in Supabase; a browser cannot
  // set it). Accounts created with Sign up have no role until then; app accounts are 'citizen'.
  var DASHBOARD_ROLES = ['admin', 'analyst', 'responder'];
  function roleOf(s) { return (s && s.user && s.user.app_metadata && s.user.app_metadata.role) || ''; }

  // Signed in, but no dashboard role yet: explain, offer "Check again" (refreshes the token, which carries the role)
  // and "Sign out". The page itself never mounts, so it never asks the database for data it cannot read.
  function showWaiting(s) {
    var role = roleOf(s);
    var box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText = 'font-family: Inter, system-ui, sans-serif; max-width: 520px; margin: 15vh auto; padding: 28px; box-sizing: border-box; ' +
      'background: #FFFFFF; border: 1px solid #EFE4DA; border-radius: 20px; color: #2A1D17; font-size: 15px; line-height: 1.55; box-shadow: 0 12px 40px rgba(0,0,0,.25)';
    var title = document.createElement('strong');
    title.style.cssText = 'display:block;font-size:20px;margin-bottom:8px';
    title.textContent = 'Your account is waiting for access';
    var text = document.createElement('p');
    text.style.cssText = 'margin:0';
    text.textContent = 'You are signed in as ' + ((s.user && s.user.email) || 'this account') + '. ' +
      (role === 'citizen' ? 'This is a Fako Watch app account; the dashboard is for Civil Protection staff. ' : '') +
      'An administrator must give your account a role (analyst or admin) in Settings → Team and roles. Then choose "Check again".';
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:18px';
    var btn = 'min-height:44px;padding:0 18px;border-radius:12px;font:inherit;font-weight:700;cursor:pointer;';
    var again = document.createElement('button');
    again.type = 'button'; again.textContent = 'Check again';
    again.style.cssText = btn + 'border:0;background:#C9480E;color:#FFFFFF';
    again.onclick = function () {
      again.disabled = true; again.textContent = 'Checking…';
      getClient().auth.refreshSession().catch(function () {}).then(function () { location.reload(); });
    };
    var out = document.createElement('button');
    out.type = 'button'; out.textContent = 'Sign out';
    out.style.cssText = btn + 'border:1.5px solid #E3D6CB;background:#FFFFFF;color:#2A1D17';
    out.onclick = function () { signOut(); };
    row.appendChild(again); row.appendChild(out);
    box.appendChild(title); box.appendChild(text); box.appendChild(row);
    var host = document.getElementById('app') || document.body;
    host.innerHTML = '';
    host.appendChild(box);
  }

  // Resolves with the session when someone with a dashboard role is signed in. No session: the login page.
  // A session without a dashboard role: the "waiting for access" message, and the page does not mount.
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
      if (DASHBOARD_ROLES.indexOf(roleOf(session)) < 0) { showWaiting(session); return NEVER; }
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
    DASHBOARD_ROLES: DASHBOARD_ROLES,
    signOut: signOut,
    email: email,
    initials: initials,
    safeNext: safeNext,
    hashParams: hashParams,
    LOGIN_PAGE: LOGIN_PAGE,
    HOME_PAGE: HOME_PAGE
  };
})();
