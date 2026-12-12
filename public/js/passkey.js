(() => {
  const toBuf = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer; };
  const toB64u = (b) => { let s = ''; new Uint8Array(b).forEach((x) => { s += String.fromCharCode(x); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const post = async (body) => {
    const r = await fetch('/api/staff/passkey', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  };
  const friendly = (e) => {
    if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return new Error('Cancelled. Try again when you are ready.');
    if (e && e.name === 'InvalidStateError') return new Error('This device is already added.');
    if (e && e.name === 'SecurityError') return new Error('Fingerprint sign-in only works on the real website address.');
    if (e && (e.name === 'UnknownError' || e.name === 'NotReadableError' || /credential manager/i.test(e.message || ''))) return new Error("This phone's passkey saver isn't working. On Android: Settings → search \"Passkeys\" (or \"Passwords & accounts\") → choose Google as the service, update Google Play services, restart the phone, then try again. You can keep signing in with your password meanwhile.");
    return e instanceof Error ? e : new Error('Something went wrong. Try again.');
  };
  const supported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.get);

  async function signIn() {
    const { ticket, options: o } = await post({ action: 'login-options' });
    let c;
    try {
      c = await navigator.credentials.get({ publicKey: {
        challenge: toBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification, hints: ['client-device'],
        allowCredentials: (o.allowCredentials || []).map((a) => ({ ...a, id: toBuf(a.id) })),
      } });
    } catch (e) { if (e && e.name === 'NotAllowedError') throw new Error("No fingerprint was used. If this device isn't added yet, sign in with your password, then add it from your name menu."); throw friendly(e); }
    if (!c) throw new Error('Cancelled. Try again when you are ready.');
    return post({ action: 'login-verify', ticket, response: {
      id: c.id, rawId: toB64u(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {},
      authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: {
        clientDataJSON: toB64u(c.response.clientDataJSON), authenticatorData: toB64u(c.response.authenticatorData),
        signature: toB64u(c.response.signature), userHandle: c.response.userHandle ? toB64u(c.response.userHandle) : undefined,
      },
    } });
  }

  async function add(password, name) {
    const { ticket, options: o } = await post({ action: 'reg-options', ...(password ? { password } : {}), name });
    let c;
    try {
      c = await navigator.credentials.create({ publicKey: {
        challenge: toBuf(o.challenge), rp: o.rp, timeout: o.timeout, attestation: o.attestation, pubKeyCredParams: o.pubKeyCredParams,
        user: { ...o.user, id: toBuf(o.user.id) }, authenticatorSelection: { ...o.authenticatorSelection, authenticatorAttachment: 'platform' }, hints: o.hints || ['client-device'],
        excludeCredentials: (o.excludeCredentials || []).map((a) => ({ ...a, id: toBuf(a.id) })),
      } });
    } catch (e) {
      if (e && (e.name === 'NotSupportedError' || e.name === 'NotAllowedError')) throw new Error("This phone couldn't save a fingerprint login. Make sure it has a fingerprint and screen lock set up, and (on Android) Google Password Manager is on: Settings → search \"Passkeys\". Then try again.");
      throw friendly(e);
    }
    if (!c) throw new Error('Cancelled. Try again when you are ready.');
    return post({ action: 'reg-verify', ticket, response: {
      id: c.id, rawId: toB64u(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {},
      authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: {
        clientDataJSON: toB64u(c.response.clientDataJSON), attestationObject: toB64u(c.response.attestationObject),
        transports: c.response.getTransports ? c.response.getTransports() : [],
      },
    } });
  }

  const guessName = () => {
    const u = navigator.userAgent;
    if (/iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone/.test(u)) return 'iPhone';
    if (/Android/.test(u)) return /Mobile/.test(u) ? 'Android phone' : 'Android tablet';
    if (/Macintosh/.test(u)) return 'Mac';
    if (/Windows/.test(u)) return 'Windows computer';
    return 'This device';
  };
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { return null; } return null; };
  const known = () => store('ddPk') === '1';
  const remember = () => store('ddPk', '1');
  const forget = () => store('ddPk', null);
  const canUseHere = async () => { try { return supported() && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; } };

  // After a password sign-in: one tap to turn on fingerprint for next time.
  async function offer() {
    if (known() || Number(store('ddPkLater') || 0) > Date.now() || !(await canUseHere())) return;
    const d = document.createElement('dialog'); d.className = 'pk-offer';
    const dev = guessName() === 'This device' ? 'this device' : 'this ' + guessName();
    d.innerHTML = `<div class="dlg"><div class="pk-offer-ico" aria-hidden="true">👆</div>
      <h3>Sign in faster next time?</h3>
      <p>Use your <b>fingerprint or Face ID</b> on ${dev} instead of typing your password and code.</p>
      <button class="btn" type="button" data-pk-yes>👆 Yes, use my fingerprint</button>
      <button class="btn ghost" type="button" data-pk-no>Not now</button>
      <p class="note" role="status"></p></div>`;
    document.body.appendChild(d); d.showModal();
    const note = d.querySelector('.note'), yes = d.querySelector('[data-pk-yes]'), no = d.querySelector('[data-pk-no]');
    const close = () => { d.close(); d.remove(); };
    no.onclick = () => { store('ddPkLater', String(Date.now() + 30 * 864e5)); close(); };
    yes.onclick = async () => {
      yes.disabled = true; note.textContent = ''; note.classList.remove('err');
      try {
        await add(undefined, guessName()); remember();
        d.querySelector('.dlg').innerHTML = '<div class="pk-offer-ico" aria-hidden="true">✅</div><h3>All set!</h3><p>Next time, just tap <b>👆 Sign in with fingerprint</b>.</p><button class="btn" type="button" data-pk-ok>Done</button>';
        d.querySelector('[data-pk-ok]').onclick = close;
      } catch (e) {
        if (/already added/i.test(e.message)) { remember(); close(); return; }
        note.textContent = e.message; note.classList.add('err'); yes.disabled = false;
      }
    };
  }

  // On the sign-in screen: if this device has a fingerprint login, make it the big first button.
  function setupLogin(btn, form, onSignedIn, onError) {
    if (!btn || !supported()) return;
    btn.hidden = false;
    if (known()) {
      btn.classList.remove('ghost'); btn.classList.add('pk-primary');
      const or = document.createElement('p'); or.className = 'pk-or'; or.textContent = 'or sign in with your password';
      form.prepend(or); form.prepend(btn);
      btn.textContent = '👆 Sign in with fingerprint';
    }
    btn.onclick = async () => {
      btn.disabled = true;
      try { await signIn(); remember(); await onSignedIn(); }
      catch (e) { if (/isn't set up/.test(e.message)) forget(); onError(e); }
      btn.disabled = false;
    };
  }
  window.DDPasskey = { supported, signIn, add, guessName, offer, setupLogin, remember, forget, known };
})();
