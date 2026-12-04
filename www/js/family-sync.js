/* Local-first family list sharing over Firebase Realtime Database. */
(function () {
  const CONFIG = window.FIREBASE_CONFIG || {};
  const LOCAL_KEY = 'compras-sync-v1';
  const SDK_VERSION = '13.4.0';
  let sdkPromise;
  let firebaseApp;
  let database;
  let auth;
  let householdRef;
  let currentUid = '';
  let pendingHandler = () => {};
  let statusHandler = () => {};
  let flushing = false;
  let activePendingId = '';

  function loadState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
      return {
        household: parsed.household || null,
        outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
        inbox: Array.isArray(parsed.inbox) ? parsed.inbox : [],
      };
    } catch (_) {
      return { household: null, outbox: [], inbox: [] };
    }
  }

  let state = loadState();
  function saveState() {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
    statusHandler(getStatus());
  }

  function getStatus() {
    const waiting = state.inbox.filter((entry) => entry.status !== 'applied').length;
    return {
      configured: isConfigured(),
      connected: Boolean(database && navigator.onLine),
      outboxCount: state.outbox.reduce((sum, batch) => sum + batch.items.length, 0),
      pendingCount: waiting,
      joined: Boolean(state.household),
    };
  }

  function isConfigured() {
    return Boolean(CONFIG.apiKey && CONFIG.databaseURL && CONFIG.projectId && CONFIG.appId);
  }

  function randomHex(bytes) {
    if (!window.crypto || !window.crypto.getRandomValues) throw new Error('Este aparelho não oferece geração segura de códigos.');
    const values = new Uint8Array(bytes);
    window.crypto.getRandomValues(values);
    return Array.from(values, (value) => value.toString(16).padStart(2, '0')).join('');
  }

  function loadScript(name) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-${name}-compat.js`;
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Não foi possível carregar os recursos de sincronização. Verifique a conexão com a internet.'));
      document.head.appendChild(script);
    });
  }

  async function ensureSdk() {
    if (!isConfigured()) throw new Error('A conexão com o Firebase ainda não foi configurada neste projeto.');
    if (!sdkPromise) {
      sdkPromise = (async () => {
        if (!window.firebase) await loadScript('app');
        if (!window.firebase.auth) await loadScript('auth');
        if (!window.firebase.database) await loadScript('database');
        firebaseApp = window.firebase.apps.length ? window.firebase.app() : window.firebase.initializeApp(CONFIG);
        auth = firebaseApp.auth();
        database = firebaseApp.database();
      })().catch((error) => {
        sdkPromise = null;
        throw error;
      });
    }
    await sdkPromise;
  }

  async function signIn() {
    if (!auth.currentUser) await auth.signInAnonymously();
    currentUid = auth.currentUser.uid;
    return currentUid;
  }

  function deliverPending() {
    if (activePendingId) return;
    const next = state.inbox.find((entry) => entry.status === 'pending');
    if (next) {
      activePendingId = next.id;
      pendingHandler(next, actions);
    }
    statusHandler(getStatus());
  }

  function listenForUpdates() {
    if (!state.household || !database || householdRef) return;
    householdRef = database.ref(`households/${state.household.id}`);
    householdRef.child('updates').on('child_added', (snapshot) => {
      const batch = snapshot.val();
      if (!batch || batch.senderUid === currentUid || !Array.isArray(batch.items)) return;
      if (state.inbox.some((entry) => entry.id === snapshot.key)) return;
      state.inbox.push({ id: snapshot.key, items: batch.items, senderUid: batch.senderUid, status: 'pending' });
      saveState();
      deliverPending();
    }, (error) => statusHandler({ ...getStatus(), error: error.message }));
  }

  async function initialize() {
    if (!isConfigured() || !state.household) {
      statusHandler(getStatus());
      return false;
    }
    await ensureSdk();
    await signIn();
    const memberRef = database.ref(`households/${state.household.id}/members/${currentUid}`);
    const member = await memberRef.once('value');
    if (!member.exists()) await memberRef.set(state.household.secret);
    listenForUpdates();
    deliverPending();
    flushOutbox();
    statusHandler(getStatus());
    return true;
  }

  async function createHousehold() {
    await ensureSdk();
    await signIn();
    const id = randomHex(20);
    const secret = randomHex(24);
    const ref = database.ref(`households/${id}`);
    await ref.set({
      inviteSecret: secret,
      members: { [currentUid]: secret },
      updates: {},
    });
    state.household = { id, secret };
    saveState();
    householdRef = null;
    listenForUpdates();
    return `${id}.${secret}`;
  }

  async function joinHousehold(code) {
    const parts = String(code || '').trim().split('.');
    if (parts.length !== 2 || !/^[a-f\d]{40}$/i.test(parts[0]) || !/^[a-f\d]{48}$/i.test(parts[1])) {
      throw new Error('O código deve estar no formato recebido de quem criou o grupo.');
    }
    await ensureSdk();
    await signIn();
    const [id, secret] = parts;
    await database.ref(`households/${id}/members/${currentUid}`).set(secret);
    state.household = { id, secret };
    saveState();
    householdRef = null;
    await initialize();
    return true;
  }

  function queueItem(item) {
    if (!item || !item.name) return;
    if (!item.syncId) item.syncId = randomHex(16);
    state.outbox.push({
      id: `${Date.now()}-${randomHex(8)}`,
      items: [{ type: 'add', syncId: item.syncId, name: item.name, sector: item.sector, qty: item.qty, price: item.price }],
    });
    saveState();
    statusHandler(getStatus());
  }

  function queueRemoval(item) {
    if (!item || !item.name) return;
    state.outbox.push({
      id: `${Date.now()}-${randomHex(8)}`,
      items: [{ type: 'remove', syncId: item.syncId || '', name: item.name, sector: item.sector || '' }],
    });
    saveState();
    statusHandler(getStatus());
  }

  function removeOutboxBatch(id) {
    state.outbox = state.outbox.filter((batch) => batch.id !== id);
    saveState();
  }

  async function flushOutbox() {
    if (flushing || !state.household || !state.outbox.length || !navigator.onLine) return;
    flushing = true;
    try {
      await ensureSdk();
      await signIn();
      const batches = state.outbox.slice();
      for (const batch of batches) {
        const write = database.ref(`households/${state.household.id}/updates/${batch.id}`).set({
          senderUid: currentUid,
          createdAt: window.firebase.database.ServerValue.TIMESTAMP,
          items: batch.items,
        }).then(() => removeOutboxBatch(batch.id));
        await Promise.race([write, new Promise((resolve) => window.setTimeout(resolve, 3500))]);
      }
    } catch (_) {
      // Keep unsent entries locally; the next online event or button press retries them.
    } finally {
      flushing = false;
      statusHandler(getStatus());
    }
  }

  const actions = {
    dismiss(id) {
      const entry = state.inbox.find((candidate) => candidate.id === id);
      if (entry) entry.status = 'dismissed';
      activePendingId = '';
      saveState();
      deliverPending();
    },
    markApplied(id) {
      const entry = state.inbox.find((candidate) => candidate.id === id);
      if (entry) entry.status = 'applied';
      activePendingId = '';
      saveState();
      deliverPending();
    },
    showPending() {
      if (activePendingId) return false;
      const entry = state.inbox.find((candidate) => candidate.status !== 'applied');
      if (!entry) return false;
      entry.status = 'pending';
      saveState();
      deliverPending();
      return true;
    },
  };

  function open(app) {
    if (!isConfigured()) {
      app.dialog.alert('Para ativar o compartilhamento, crie um projeto Firebase, habilite o Realtime Database e preencha www/js/firebase-config.js. O app continuará funcionando offline até isso ser feito.');
      return;
    }
    const pending = state.inbox.find((entry) => entry.status !== 'applied');
    if (pending) {
      actions.showPending();
      return;
    }
    app.dialog.create({
      title: 'Lista da família',
      text: state.household ? 'Envie os novos itens ou confira atualizações pendentes.' : 'Crie um grupo familiar ou entre com o código de convite.',
      verticalButtons: true,
      buttons: [
        { text: 'Fechar' },
        ...(state.household ? [
          { text: 'Enviar atualizações', bold: true, onClick: () => {
            if (state.outbox.length) flushOutbox();
            else app.dialog.alert('Não há novos itens aguardando envio.');
          } },
          { text: 'Mostrar código do grupo', onClick: () => app.dialog.alert(`Compartilhe este código somente com sua família:<br><strong>${state.household.id}.${state.household.secret}</strong>`) },
        ] : [
          { text: 'Criar grupo', bold: true, onClick: async () => {
            try {
              const code = await createHousehold();
              app.dialog.alert(`Grupo criado. Guarde e compartilhe este código somente com sua família:<br><strong>${code}</strong>`);
            } catch (error) { app.dialog.alert(error.message); }
          } },
          { text: 'Entrar com código', onClick: () => app.dialog.prompt('Cole o código enviado por quem criou o grupo.', 'Entrar no grupo', async (code) => {
            try { await joinHousehold(code); app.dialog.alert('Celular conectado ao grupo da família.'); }
            catch (error) { app.dialog.alert(error.message); }
          }) },
        ]),
      ],
    }).open();
  }

  window.createFamilySync = function createFamilySync(options) {
    pendingHandler = options.onPending || pendingHandler;
    statusHandler = options.onStatus || statusHandler;
    window.addEventListener('online', () => { initialize().catch(() => {}); flushOutbox(); });
    window.addEventListener('focus', () => { initialize().catch(() => {}); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') initialize().catch(() => {});
    });
    initialize().catch((error) => statusHandler({ ...getStatus(), error: error.message }));
    return { open: () => open(options.app), queueItem, queueRemoval, flushOutbox, actions, getStatus };
  };
})();
