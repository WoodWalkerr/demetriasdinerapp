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
    return e instanceof Error ? e : new Error('Something went wrong. Try again.');
  };
  const supported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.get);

  async function signIn() {
    const { ticket, options: o } = await post({ action: 'login-options' });
    let c;
    try {
      c = await navigator.credentials.get({ publicKey: {
        challenge: toBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification,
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
    const { ticket, options: o } = await post({ action: 'reg-options', password, name });
    let c;
    try {
      c = await navigator.credentials.create({ publicKey: {
        challenge: toBuf(o.challenge), rp: o.rp, timeout: o.timeout, attestation: o.attestation, pubKeyCredParams: o.pubKeyCredParams,
        user: { ...o.user, id: toBuf(o.user.id) }, authenticatorSelection: o.authenticatorSelection,
        excludeCredentials: (o.excludeCredentials || []).map((a) => ({ ...a, id: toBuf(a.id) })),
      } });
    } catch (e) { throw friendly(e); }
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
  window.DDPasskey = { supported, signIn, add, guessName };
})();
