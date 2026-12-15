const $ = id => document.getElementById(id);
const STORE = 'fuelAnalysisData.v1';
const SOURCE_STORE = 'fuelAnalysisSources.v1';
const SUPABASE_DELETE_BATCH_SIZE = 25;
const reportOnly = document.body.classList.contains('report-only');
let all = [];        // every stored flight record
let sources = [];    // uploaded reports represented by stored flights
let charts = {};
let storeMigrated = false;
let cloudAuth = null;
let supabaseDb = null;
let cloudReady = false;
let canWriteData = false;
let cloudRefreshInProgress = false;
let preserveLocalCache = false;
let localCacheAvailable = true;
let localCacheWarning = false;
let cloudSyncInProgress = false;
let cloudSyncQueue = Promise.resolve();
let cloudFlightDocs = new Map();
let cloudSourceDocs = new Map();
let unsubscribeCloud = [];
let pendingSignedOutMessage = '';

// ---------- helpers ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { const n = parseFloat(String(v).replace(/,/g, '')); return isNaN(n) ? null : n; };
const pad = n => String(n).padStart(2, '0');
function toISO(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) { const d = new Date(v.getTime() + 12 * 3600e3); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400e3)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/); if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);   // dd/mm/yyyy
  const d = new Date(s); return isNaN(d) ? null : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
const utc = iso => new Date(iso + 'T12:00:00Z');
const fmtDay = iso => utc(iso).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'2-digit', timeZone:'UTC'});
const fmtMonth = month => utc(month + '-01').toLocaleDateString('en-GB', {month:'long', year:'numeric', timeZone:'UTC'});
function isoWeek(iso) {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 864e5 + 1) / 7);
}
function fmtWeekRange(iso) {
  const start = utc(iso), end = utc(weekEnd(iso));
  const startLabel = start.toLocaleDateString('en-US', {month:'long', day:'numeric', timeZone:'UTC'});
  const endLabel = end.toLocaleDateString('en-US', {month:'long', day:'numeric', timeZone:'UTC'});
  return startLabel + ' – ' + endLabel + ', ' + end.getUTCFullYear();
}
function weekStart(iso, startDow) {
  const d = utc(iso); const back = (d.getUTCDay() - startDow + 7) % 7;
  d.setUTCDate(d.getUTCDate() - back); return d.toISOString().slice(0, 10);
}
function weekEnd(iso) { const d = utc(iso); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); }
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const pct = list => { const o = sum(list, r => r.ofp); return o ? sum(list, r => r.saves) / o * 100 : 0; };
const f1 = v => v.toFixed(1) + '%';
const kg = v => Math.round(v).toLocaleString();
const sgn = v => (v >= 0 ? '+' : '') + Math.round(v).toLocaleString();

function group(list, keyFn) {
  const m = new Map();
  list.forEach(r => { const k = keyFn(r); if (k == null || k === '') return; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
  return m;
}

function flightSnapshot(r) {
  return {
    date:r.date, dep:r.dep || '', arr:r.arr || '', ac:r.ac || '', flt:r.flt || '',
    from:r.from || '', to:r.to || '', capt:r.capt || '', captName:r.captName || '',
    fo:r.fo || '', foName:r.foName || '', ofp:r.ofp, act:r.act, saves:r.saves
  };
}
const keyOf = r => [r.date, r.flt, r.from, r.to, r.capt, r.ac].join('|');

// ---------- load / store ----------
function loadStore() {
  const embedded = $('fuel-report-data');
  if (embedded) { all = JSON.parse(embedded.textContent); return; }
  try {
    const storedFlights = localStorage.getItem(STORE);
    if (storedFlights) {
      all = JSON.parse(storedFlights);
      if (!Array.isArray(all)) throw new Error('Stored flight data is not a list.');
    }
  } catch (e) { alert('Could not read stored flight data: ' + e.message); all = []; }
  try {
    const storedSources = localStorage.getItem(SOURCE_STORE);
    if (storedSources) {
      sources = JSON.parse(storedSources);
      if (!Array.isArray(sources)) throw new Error('Stored upload history is not a list.');
    }
  } catch (e) { alert('Could not read upload history; existing flights will be grouped as previously stored data. ' + e.message); sources = []; }
  const knownIds = new Set(sources.map(s => s.id));
  const hasUntrackedFlights = all.some(r => !Array.isArray(r.sources) || !r.sources.length || r.sources.some(id => !knownIds.has(id)));
  if (hasUntrackedFlights || (!sources.length && all.length)) {
    if (!knownIds.has('legacy')) sources.unshift({id:'legacy', name:'Previously stored flights (source unknown)', importedAt:null, legacy:true});
    const validIds = new Set(sources.map(s => s.id));
    all.forEach(r => {
      const currentIds = Array.isArray(r.sources) ? r.sources.filter(id => validIds.has(id)) : [];
      if (!currentIds.length || (Array.isArray(r.sources) && r.sources.some(id => !validIds.has(id)))) currentIds.push('legacy');
      r.sources = [...new Set(currentIds)];
      if (!r.sourceRows) r.sourceRows = r.sources.reduce((rows, id) => { rows[id] = flightSnapshot(r); return rows; }, {});
    });
    storeMigrated = true;
  }
  all.forEach(r => {
    r.sourceRows = r.sourceRows || {};
    (r.sources || []).forEach(id => {
      if (!r.sourceRows[id]) { r.sourceRows[id] = flightSnapshot(r); storeMigrated = true; }
    });
  });
}
function reconcileFlightSources() {
  const knownIds = new Set(sources.map(source => source.id));
  const needsFallback = all.some(record => !Array.isArray(record.sources) || !record.sources.length || record.sources.some(id => !knownIds.has(id)));
  if (!needsFallback) return false;

  let fallback = sources.find(source => source.legacy);
  if (!fallback) {
    fallback = {id:'legacy-untracked', name:'Previously stored flights (source unknown)', importedAt:null, legacy:true};
    sources.unshift(fallback);
  }
  knownIds.add(fallback.id);

  all.forEach(record => {
    const originalIds = Array.isArray(record.sources) ? record.sources : [];
    const validIds = [...new Set(originalIds.filter(id => knownIds.has(id)))];
    const hasMissingSource = !originalIds.length || originalIds.some(id => !knownIds.has(id));
    if (hasMissingSource && !validIds.includes(fallback.id)) validIds.push(fallback.id);
    record.sources = [...new Set(validIds)];
    record.sourceRows = record.sourceRows || {};
    record.sources.forEach(id => {
      if (!record.sourceRows[id]) record.sourceRows[id] = flightSnapshot(record);
    });
  });
  storeMigrated = true;
  return true;
}
function reportLocalCacheFailure(error) {
  localCacheAvailable = false;
  localCacheWarning = true;
  console.warn('Shared Supabase data is unaffected, but the browser local cache could not be updated:', error);
}

function saveLocalStore() {
  if (reportOnly) return true;
  if (!localCacheAvailable) return false;
  let previousFlights, previousSources, captured = false;
  try {
    previousFlights = localStorage.getItem(STORE);
    previousSources = localStorage.getItem(SOURCE_STORE);
    captured = true;
    localStorage.setItem(SOURCE_STORE, JSON.stringify(sources));
    localStorage.setItem(STORE, JSON.stringify(all));
    storeMigrated = false;
    return true;
  } catch (e) {
    if (captured) {
      try {
        if (previousSources === null) localStorage.removeItem(SOURCE_STORE); else localStorage.setItem(SOURCE_STORE, previousSources);
        if (previousFlights === null) localStorage.removeItem(STORE); else localStorage.setItem(STORE, previousFlights);
      } catch (restoreError) {
        reportLocalCacheFailure(restoreError);
        return false;
      }
    }
    reportLocalCacheFailure(e);
    return false;
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function flightDocumentId(record) {
  const bytes = new TextEncoder().encode(keyOf(record));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function currentCloudDocs(items, idFor) {
  const docs = new Map();
  for (const item of items) {
    const id = await idFor(item);
    docs.set(id, {data:item, json:stableJson(item)});
  }
  return docs;
}

async function loadSupabaseRows(table) {
  const rows = [];
  const batchSize = 1000;
  for (let offset = 0; ; offset += batchSize) {
    const {data, error} = await supabaseDb.from(table).select('id,data').range(offset, offset + batchSize - 1);
    if (error) throw new Error('Could not load ' + table + ': ' + error.message);
    rows.push(...(data || []));
    if (!data || data.length < batchSize) return rows;
  }
}

async function syncCloudCollection(collection, currentDocs, previousDocs) {
  const upserts = [];
  const deletions = [];
  currentDocs.forEach((value, id) => {
    const previous = previousDocs.get(id);
    if (!previous || previous.json !== value.json) upserts.push({id, data:value.data});
  });
  previousDocs.forEach((_, id) => {
    if (!currentDocs.has(id)) deletions.push(id);
  });

  for (let offset = 0; offset < upserts.length; offset += 400) {
    const rows = upserts.slice(offset, offset + 400).map(({id, data}) => ({id, data}));
    const {error} = await supabaseDb.from(collection).upsert(rows, {onConflict:'id'});
    if (error) throw new Error('Could not save ' + collection + ': ' + error.message);
  }
  for (let offset = 0; offset < deletions.length; offset += SUPABASE_DELETE_BATCH_SIZE) {
    const ids = deletions.slice(offset, offset + SUPABASE_DELETE_BATCH_SIZE);
    const {error} = await supabaseDb.from(collection).delete().in('id', ids);
    if (error) throw new Error('Could not delete from ' + collection + ': ' + error.message);
  }
  return currentDocs;
}

async function syncCloudStoreOnce() {
  if (!cloudReady || reportOnly) return;
  cloudSyncInProgress = true;
  try {
    const [nextFlights, nextSources] = await Promise.all([
      currentCloudDocs(all, flightDocumentId),
      currentCloudDocs(sources, source => source.id)
    ]);
    await Promise.all([
      syncCloudCollection('fuel_flights', nextFlights, cloudFlightDocs),
      syncCloudCollection('fuel_sources', nextSources, cloudSourceDocs)
    ]);
    cloudFlightDocs = nextFlights;
    cloudSourceDocs = nextSources;
  } finally {
    cloudSyncInProgress = false;
  }
}

function syncCloudStore() {
  const run = () => syncCloudStoreOnce();
  const current = cloudSyncQueue.then(run, run);
  cloudSyncQueue = current.catch(() => {});
  return current;
}

async function saveStore() {
  if (reportOnly) return true;
  if (cloudReady && !canWriteData) {
    alert('This account has read-only access. Only the dashboard administrator can change shared data.');
    return false;
  }
  if (!cloudReady) return saveLocalStore();
  try {
    await syncCloudStore();
  } catch (error) {
    alert('Could not sync changes to the shared Supabase database: ' + error.message + '. Your change was not saved locally. Check your sign-in and Supabase row-level security policies, then try again.');
    return false;
  }
  saveLocalStore();
  return true;
}

function setAuthView(view) {
  const views = ['signIn', 'register', 'reset'];
  views.forEach(name => $(name + 'Form').classList.toggle('hidden', name !== view));
  $('showSignIn').classList.toggle('active', view === 'signIn');
  $('showRegister').classList.toggle('active', view === 'register');
  $('showSignIn').setAttribute('aria-selected', String(view === 'signIn'));
  $('showRegister').setAttribute('aria-selected', String(view === 'register'));
  $('authTitle').textContent = view === 'register' ? 'Create your account' : view === 'reset' ? 'Reset your password' : 'Sign in to access shared flight data';
  $('resendVerification').classList.add('hidden');
}

function showAuthState(ready, message) {
  $('firebaseGate').classList.toggle('hidden', ready);
  $('uploadCard').classList.toggle('hidden', !ready);
  $('signOut').classList.toggle('hidden', !(cloudAuth && cloudAuth.currentUser));
  $('syncData').classList.toggle('hidden', !ready);
  $('resendVerification').classList.toggle('hidden', !(cloudAuth && cloudAuth.currentUser && !cloudAuth.currentUser.emailVerified));
  $('authStatus').textContent = message;
}

function setSupabaseSnapshot(type, payload) {
  if (!cloudReady || cloudSyncInProgress || !cloudAuth.currentUser || !cloudAuth.currentUser.emailVerified) return;
  const currentDocs = type === 'flights' ? cloudFlightDocs : cloudSourceDocs;
  const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
  if (!row || !row.id) {
    console.error('Received a Supabase live update without a record ID.', payload);
    return;
  }
  if (payload.eventType === 'DELETE') {
    currentDocs.delete(row.id);
  } else {
    if (!row.data || typeof row.data !== 'object') {
      console.error('Received a Supabase live update without record data.', payload);
      return;
    }
    currentDocs.set(row.id, {data:row.data, json:stableJson(row.data)});
  }
  if (currentDocs.size) preserveLocalCache = false;
  if (type === 'flights') all = [...currentDocs.values()].map(item => item.data);
  else sources = [...currentDocs.values()].map(item => item.data);
  if (!preserveLocalCache) saveLocalStore();
  refresh('Shared data updated. ');
}

async function loadTeamCloudData() {
  showAuthState(false, 'Loading shared flight data...');
  $('report').classList.add('hidden');
  $('uploadCard').classList.add('hidden');
  unsubscribeCloud.forEach(unsubscribe => unsubscribe());
  unsubscribeCloud = [];
  cloudReady = false;

  await cloudAuth.currentUser.getIdToken();
  const [flightRows, sourceRows, adminResult] = await Promise.all([
    loadSupabaseRows('fuel_flights'),
    loadSupabaseRows('fuel_sources'),
    supabaseDb.rpc('is_fuel_admin')
  ]);
  if (adminResult.error) throw new Error('Could not check administrator access: ' + adminResult.error.message);
  canWriteData = adminResult.data === true;
  cloudFlightDocs = new Map(flightRows.map(row => [row.id, {data:row.data, json:stableJson(row.data)}]));
  cloudSourceDocs = new Map(sourceRows.map(row => [row.id, {data:row.data, json:stableJson(row.data)}]));

  if (!flightRows.length && !sourceRows.length) {
    if (canWriteData) {
      loadStore();
    } else {
      all = [];
      sources = [];
      try {
        preserveLocalCache = !!(localStorage.getItem(STORE) || localStorage.getItem(SOURCE_STORE));
      } catch (error) {
        localCacheAvailable = false;
        preserveLocalCache = false;
        console.warn('Could not inspect this browser’s local cache:', error);
      }
    }
    cloudReady = true;
    if (canWriteData && (all.length || sources.length || storeMigrated) && !(await saveStore())) {
      cloudReady = false;
      throw new Error('Could not move this browser’s existing data into Supabase.');
    }
  } else {
    all = flightRows.map(row => row.data);
    sources = sourceRows.map(row => row.data);
    storeMigrated = false;
    preserveLocalCache = false;
    const sourcesReconciled = reconcileFlightSources();
    saveLocalStore();
    cloudReady = true;
    if (sourcesReconciled && canWriteData && !(await saveStore())) {
      cloudReady = false;
      throw new Error('Could not link all stored flight data to the report manager.');
    }
    refresh('');
  }

  subscribeToCloudUpdates();
  document.querySelectorAll('.admin-only').forEach(element => element.classList.toggle('hidden', !canWriteData));
  $('readOnlyNotice').classList.toggle('hidden', canWriteData);
  $('uploadHeading').textContent = canWriteData ? 'Bring your flight data' : 'View shared flight data';
  showAuthState(true, 'Signed in as ' + (cloudAuth.currentUser.email || 'email account') + (canWriteData ? ' · administrator access.' : ' · read-only access.'));
  refresh('');
}

function subscribeToCloudUpdates() {
  const channel = supabaseDb.channel('fuel-analysis-team')
    .on('postgres_changes', {event:'*', schema:'public', table:'fuel_flights'}, payload => setSupabaseSnapshot('flights', payload))
    .on('postgres_changes', {event:'*', schema:'public', table:'fuel_sources'}, payload => setSupabaseSnapshot('sources', payload))
    .subscribe(status => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.error('Supabase live updates are unavailable:', status);
    });
  unsubscribeCloud = [() => { supabaseDb.removeChannel(channel); }];
}

async function syncSharedData() {
  if (cloudRefreshInProgress || !cloudReady || !cloudAuth.currentUser || !cloudAuth.currentUser.emailVerified) return;
  cloudRefreshInProgress = true;
  const button = $('syncData');
  const status = $('status');
  const controls = [...document.querySelectorAll('#uploadCard button, #uploadCard input')];
  const originalDisabled = controls.map(control => control.disabled);
  const previous = {all, sources, cloudFlightDocs, cloudSourceDocs, canWriteData, preserveLocalCache};
  button.disabled = true;
  button.innerHTML = '<span aria-hidden="true">↻</span> Syncing';
  button.setAttribute('aria-busy', 'true');
  status.classList.remove('sync-error');
  status.classList.add('is-loading');
  status.textContent = 'Syncing shared flight data...';
  controls.forEach(control => { control.disabled = true; });
  unsubscribeCloud.forEach(unsubscribe => unsubscribe());
  unsubscribeCloud = [];

  try {
    await cloudAuth.currentUser.getIdToken();
    const [flightRows, sourceRows, adminResult] = await Promise.all([
      loadSupabaseRows('fuel_flights'),
      loadSupabaseRows('fuel_sources'),
      supabaseDb.rpc('is_fuel_admin')
    ]);
    if (adminResult.error) throw new Error('Could not check administrator access: ' + adminResult.error.message);

    all = flightRows.map(row => row.data);
    sources = sourceRows.map(row => row.data);
    canWriteData = adminResult.data === true;
    preserveLocalCache = false;
    cloudFlightDocs = new Map(flightRows.map(row => [row.id, {data:row.data, json:stableJson(row.data)}]));
    cloudSourceDocs = new Map(sourceRows.map(row => [row.id, {data:row.data, json:stableJson(row.data)}]));
    const sourcesReconciled = reconcileFlightSources();
    if (sourcesReconciled && canWriteData) await syncCloudStore();

    saveLocalStore();
    document.querySelectorAll('.admin-only').forEach(element => element.classList.toggle('hidden', !canWriteData));
    $('readOnlyNotice').classList.toggle('hidden', canWriteData);
    $('uploadHeading').textContent = canWriteData ? 'Bring your flight data' : 'View shared flight data';
    subscribeToCloudUpdates();
    refresh('Shared data synced. ');
    if (!all.length) $('status').textContent = 'Shared data synced. No flight data is currently stored.';
  } catch (error) {
    all = previous.all;
    sources = previous.sources;
    cloudFlightDocs = previous.cloudFlightDocs;
    cloudSourceDocs = previous.cloudSourceDocs;
    canWriteData = previous.canWriteData;
    preserveLocalCache = previous.preserveLocalCache;
    refresh('Sync failed: ' + error.message + '. ');
    status.classList.add('sync-error');
    if (!all.length) status.textContent = 'Sync failed: ' + error.message + '. Existing dashboard data is unchanged.';
    if (cloudAuth.currentUser && cloudAuth.currentUser.emailVerified) subscribeToCloudUpdates();
  } finally {
    cloudRefreshInProgress = false;
    status.classList.remove('is-loading');
    button.disabled = false;
    button.innerHTML = '<span aria-hidden="true">↻</span> Sync';
    button.removeAttribute('aria-busy');
    controls.forEach((control, index) => { control.disabled = originalDisabled[index]; });
  }
}

function authErrorMessage(error) {
  const messages = {
    'auth/email-already-in-use':'An account already exists for this email. Sign in or reset your password.',
    'auth/invalid-credential':'The email or password is incorrect.',
    'auth/invalid-email':'Enter a valid email address.',
    'auth/weak-password':'Choose a stronger password with at least 6 characters.',
    'auth/user-disabled':'This account has been disabled.',
    'auth/user-not-found':'No account was found for this email.',
    'auth/wrong-password':'The email or password is incorrect.',
    'auth/too-many-requests':'Too many attempts. Wait a while and try again.',
    'auth/network-request-failed':'Network error. Check your connection and try again.'
  };
  return messages[error.code] || error.message;
}

function initializeTeamCloud() {
  if (reportOnly) return;
  try {
    if (!window.firebase || !window.fuelFirebaseConfig) throw new Error('Firebase Auth SDK or web configuration did not load.');
    if (!window.supabase || !window.fuelSupabaseConfig) throw new Error('Supabase SDK or web configuration did not load.');
    firebase.initializeApp(window.fuelFirebaseConfig);
    cloudAuth = firebase.auth();
    supabaseDb = window.supabase.createClient(window.fuelSupabaseConfig.url, window.fuelSupabaseConfig.publishableKey, {
      accessToken: async () => {
        const user = cloudAuth.currentUser;
        return user && user.emailVerified ? user.getIdToken() : null;
      }
    });
    setAuthView('signIn');
    $('showSignIn').addEventListener('click', () => setAuthView('signIn'));
    $('showRegister').addEventListener('click', () => setAuthView('register'));
    $('showReset').addEventListener('click', () => {
      $('resetEmail').value = $('signInEmail').value.trim();
      setAuthView('reset');
    });
    $('backToSignIn').addEventListener('click', () => setAuthView('signIn'));
    $('signInForm').addEventListener('submit', async event => {
      event.preventDefault();
      const button = $('signInForm').querySelector('[type="submit"]');
      button.disabled = true;
      $('authStatus').textContent = 'Signing in...';
      try {
        await cloudAuth.signInWithEmailAndPassword($('signInEmail').value.trim(), $('signInPassword').value);
        $('signInPassword').value = '';
      } catch (error) {
        $('authStatus').textContent = authErrorMessage(error);
      } finally {
        button.disabled = false;
      }
    });
    $('registerForm').addEventListener('submit', async event => {
      event.preventDefault();
      const email = $('registerEmail').value.trim();
      const password = $('registerPassword').value;
      if (password !== $('confirmPassword').value) {
        $('authStatus').textContent = 'The passwords do not match.';
        return;
      }
      const button = $('registerForm').querySelector('[type="submit"]');
      button.disabled = true;
      $('authStatus').textContent = 'Creating your account and sending a verification email...';
      try {
        const credential = await cloudAuth.createUserWithEmailAndPassword(email, password);
        await credential.user.sendEmailVerification();
        const successMessage = 'Verification link sent to ' + email + '. Verify your email, then sign in.';
        pendingSignedOutMessage = successMessage;
        await cloudAuth.signOut();
        setAuthView('signIn');
        $('signInEmail').value = email;
        $('registerPassword').value = '';
        $('confirmPassword').value = '';
        $('authStatus').textContent = successMessage;
        pendingSignedOutMessage = '';
      } catch (error) {
        $('authStatus').textContent = 'Could not complete registration: ' + authErrorMessage(error);
      } finally {
        button.disabled = false;
      }
    });
    $('resetForm').addEventListener('submit', async event => {
      event.preventDefault();
      const button = $('resetForm').querySelector('[type="submit"]');
      button.disabled = true;
      try {
        await cloudAuth.sendPasswordResetEmail($('resetEmail').value.trim());
        $('authStatus').textContent = 'If an account exists for this address, a password reset link has been sent.';
      } catch (error) {
        $('authStatus').textContent = 'Could not send a reset email: ' + authErrorMessage(error);
      } finally {
        button.disabled = false;
      }
    });
    $('resendVerification').addEventListener('click', async () => {
      try {
        await cloudAuth.currentUser.sendEmailVerification();
        $('authStatus').textContent = 'A new verification link has been sent to ' + cloudAuth.currentUser.email + '.';
      } catch (error) {
        $('authStatus').textContent = 'Could not send a verification email: ' + authErrorMessage(error);
      }
    });
    $('signOut').addEventListener('click', async () => {
      try {
        await cloudAuth.signOut();
      } catch (error) {
        $('authStatus').textContent = 'Sign-out failed: ' + error.message;
      }
    });
    cloudAuth.onAuthStateChanged(async user => {
      if (!user) {
        cloudReady = false;
        canWriteData = false;
        preserveLocalCache = false;
        unsubscribeCloud.forEach(unsubscribe => unsubscribe());
        unsubscribeCloud = [];
        all = [];
        sources = [];
        $('report').classList.add('hidden');
        $('uploadCard').classList.add('hidden');
        showAuthState(false, pendingSignedOutMessage || 'Sign in or register with a verified email address to access the shared team database.');
        pendingSignedOutMessage = '';
        return;
      }
      if (!user.emailVerified) {
        cloudReady = false;
        canWriteData = false;
        $('report').classList.add('hidden');
        $('uploadCard').classList.add('hidden');
        showAuthState(false, 'Verify your email address before accessing shared flight data. Check your inbox or resend the verification link.');
        return;
      }
      showAuthState(false, 'Signed in as ' + (user.email || 'email account') + '. Checking team database access...');
      try {
        await loadTeamCloudData();
      } catch (error) {
        cloudReady = false;
        canWriteData = false;
        showAuthState(false, 'Could not access the shared database: ' + error.message + '. Check the Supabase schema/RLS setup and Firebase third-party auth connection.');
      }
    });
  } catch (error) {
    showAuthState(false, 'Dashboard services could not start: ' + error.message);
  }
}

const NO_DELAY = /^(|-+|n\/a|na|nil|none|null)$/i;
const cleanDelay = v => { const s = String(v == null ? '' : v).trim(); return NO_DELAY.test(s) ? '' : s; };
function delayLabel(s) { const m = s.match(/\bDC[-\s]?(\d{1,2})\b/i); return m ? 'DC-' + pad(m[1]) : s; }

function parseRows(json) {
  const out = []; let skipped = 0;
  json.forEach(r => {
    const g = k => { const key = Object.keys(r).find(x => x.trim().toLowerCase() === k); return key ? r[key] : null; };
    const date = toISO(g('report date')), ofp = num(g('ofp burn off')), act = num(g('actual burn off'));
    let saves = num(g('fuel saves')); if (saves == null && ofp != null && act != null) saves = ofp - act;
    if (!date || ofp == null || saves == null) { skipped++; return; }
    const gx = re => { const key = Object.keys(r).find(x => re.test(x)); return key ? cleanDelay(r[key]) : ''; };
    out.push({date, dep:gx(/delay.*dep|dep.*delay/i), arr:gx(/delay.*arr|arr.*delay/i), ac:String(g('a/c type') || '').trim(), flt:String(g('flight no') || '').trim(), from:String(g('from') || '').trim(), to:String(g('to') || '').trim(),
      capt:String(g('captain') || '').trim(), captName:String(g('captain name') || '').trim(), fo:String(g('fo') || '').trim(), foName:String(g('fo name') || '').trim(),
      ofp, act:act == null ? ofp - saves : act, saves});
  });
  return {out, skipped};
}

function showOperationProgress({eyebrow, title, message}) {
  const dialog = $('uploadResult');
  dialog.dataset.busy = 'true';
  dialog.classList.remove('failed', 'has-issues');
  dialog.classList.add('processing');
  dialog.setAttribute('aria-busy', 'true');
  $('uploadResultIcon').textContent = '';
  $('uploadResultEyebrow').textContent = eyebrow;
  $('uploadResultTitle').textContent = title;
  $('uploadResultMessage').textContent = message;
  $('uploadResultSummary').classList.add('hidden');
  $('uploadResultIssueSection').classList.add('hidden');
  $('closeUploadResult').classList.add('hidden');
  if (!dialog.open) dialog.showModal();
}

function updateOperationProgress(message) {
  $('uploadResultMessage').textContent = message;
}

function showOperationResult({success, partial = false, eyebrow, title, message, summary, issues = []}) {
  const dialog = $('uploadResult');
  const hasIssues = issues.length > 0;
  dialog.dataset.busy = 'false';
  dialog.classList.remove('processing');
  dialog.setAttribute('aria-busy', 'false');
  dialog.classList.toggle('failed', !success);
  dialog.classList.toggle('has-issues', success && (partial || hasIssues));
  $('uploadResultIcon').textContent = success ? (partial || hasIssues ? '!' : '✓') : '×';
  $('uploadResultEyebrow').textContent = eyebrow;
  $('uploadResultTitle').textContent = title;
  $('uploadResultMessage').textContent = message;
  $('uploadResultSummary').innerHTML = summary.map(([label, count]) =>
    `<div class="upload-summary-item"><strong>${Number(count).toLocaleString()}</strong><span>${label}</span></div>`
  ).join('');
  $('uploadResultIssues').innerHTML = issues.map(issue => `<li>${esc(issue)}</li>`).join('');
  $('uploadResultSummary').classList.toggle('hidden', !summary.length);
  $('uploadResultIssueSection').classList.toggle('hidden', !hasIssues);
  $('closeUploadResult').classList.remove('hidden');
  if (!dialog.open) dialog.showModal();
}

if (!reportOnly) {
$('syncData').addEventListener('click', syncSharedData);
$('file').addEventListener('change', async e => {
  if (!canWriteData) { e.target.value = ''; return; }
  const files = [...e.target.files]; if (!files.length) return;
  const previousAll = JSON.parse(JSON.stringify(all)), previousSources = sources.slice();
  let added = 0, dup = 0, skipped = 0, upd = 0, importedFiles = 0;
  const issues = [];
  const idx = new Map(all.map(r => [keyOf(r), r]));
  const fileInput = e.target;
  fileInput.disabled = true;
  $('status').classList.add('is-loading');
  $('status').textContent = `Reading and saving ${files.length} report${files.length === 1 ? '' : 's'}...`;
  showOperationProgress({
    eyebrow:'UPLOAD IN PROGRESS',
    title:'Uploading reports...',
    message:`Preparing ${files.length} report${files.length === 1 ? '' : 's'} for import.`
  });
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      updateOperationProgress(`Reading report ${i + 1} of ${files.length}: ${f.name}`);
      try {
        const buf = await f.arrayBuffer();
        const isCsv = /\.csv$/i.test(f.name);
        const wb = XLSX.read(buf, {type:'array', cellDates:true, raw:isCsv});
        if (!wb.SheetNames.length) throw new Error('The file has no worksheet to read.');
        const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {defval:null, raw:isCsv});
        const {out, skipped:fileSkipped} = parseRows(json);
        skipped += fileSkipped;
        if (!out.length) {
          issues.push(`${f.name}: no valid flight rows found${fileSkipped ? ` (${fileSkipped} unreadable row${fileSkipped === 1 ? '' : 's'}).` : '.'}`);
          continue;
        }
        const source = {id:'upload-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9), name:f.name, importedAt:new Date().toISOString()};
        sources.push(source);
        importedFiles++;
        out.forEach(r => {
          const k = keyOf(r), old = idx.get(k);
          if (old) {
            dup++;
            old.sources = Array.isArray(old.sources) ? old.sources : [];
            if (!old.sources.includes(source.id)) old.sources.push(source.id);
            old.sourceRows = old.sourceRows || {};
            old.sourceRows[source.id] = flightSnapshot(r);
            if ((r.dep || r.arr) && (old.dep !== r.dep || old.arr !== r.arr)) { old.dep = r.dep; old.arr = r.arr; upd++; }
          } else {
            const record = {...r, sources:[source.id], sourceRows:{[source.id]:flightSnapshot(r)}};
            idx.set(k, record); all.push(record); added++;
          }
        });
      } catch (err) {
        issues.push(`${f.name}: ${err.message}`);
      }
    }
    updateOperationProgress('Saving the imported data to the shared dashboard...');
    if (!(await saveStore())) {
      all = previousAll; sources = previousSources; refresh('');
      showOperationResult({
        success:false,
        eyebrow:'UPLOAD NOT COMPLETED',
        title:'No report data was saved',
        message:'The imported changes could not be saved. Check the Supabase notification and try again.',
        summary:[['Reports imported', 0], ['Unreadable rows skipped', skipped]],
        issues:issues.concat('The changes were not saved to the shared database.')
      });
      return;
    }
    refresh('Added ' + added + ' flights' + (dup ? ', ' + dup + ' already stored' : '') + (upd ? ' (delay reasons updated on ' + upd + ')' : '') + (skipped ? ', skipped ' + skipped + ' unreadable rows' : '') + '. ');
    const successful = importedFiles > 0;
    showOperationResult({
      success:successful,
      partial:issues.length > 0,
      eyebrow:successful ? (issues.length ? 'UPLOAD FINISHED WITH ISSUES' : 'UPLOAD COMPLETE') : 'UPLOAD NOT COMPLETED',
      title:successful ? (issues.length ? 'Upload finished with some issues' : 'Upload successful') : 'No report data was imported',
      message:successful
        ? (issues.length ? 'Valid report data was saved. Check the notes below for files or rows that could not be imported.' : 'Your report data has been saved to the shared dashboard.')
        : 'No valid flight rows were found, so no reports were added.',
      summary:[['Reports imported', importedFiles], ['New flights added', added], ['Already in dashboard', dup], ['Unreadable rows skipped', skipped], ['Delay details updated', upd]],
      issues
    });
  } finally {
    fileInput.disabled = false;
    fileInput.value = '';
    $('status').classList.remove('is-loading');
  }
});
$('closeUploadResult').addEventListener('click', () => $('uploadResult').close());
$('uploadResult').addEventListener('cancel', event => {
  if ($('uploadResult').dataset.busy === 'true') event.preventDefault();
});
function renderUploadList() {
  const counts = new Map(sources.map(source => [source.id, 0]));
  all.forEach(r => (r.sources || []).forEach(id => counts.set(id, (counts.get(id) || 0) + 1)));
  const ordered = sources.slice().sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
  $('uploadDataSummary').textContent = `Showing ${ordered.length.toLocaleString()} reports and ${all.length.toLocaleString()} unique flight records stored in the shared dashboard.`;
  $('uploadList').innerHTML = ordered.map(source => {
    const when = source.importedAt ? new Date(source.importedAt).toLocaleString() : 'Original upload date unavailable';
    const note = source.legacy ? 'Older records; original file is unknown' : when;
    return `<label class="upload-item"><input type="checkbox" class="upload-select" value="${esc(source.id)}"><span><strong>${esc(source.name)}</strong><small>${(counts.get(source.id) || 0).toLocaleString()} flights · ${esc(note)}</small></span></label>`;
  }).join('');
  $('uploadListEmpty').classList.toggle('hidden', ordered.length > 0);
  $('selectAllUploads').checked = false;
  updateUploadSelection();
}

function updateUploadSelection() {
  const boxes = [...document.querySelectorAll('.upload-select')];
  const selected = boxes.filter(box => box.checked).length;
  $('selectedUploadCount').textContent = selected + ' selected';
  $('deleteUploads').disabled = selected === 0;
  $('selectAllUploads').checked = boxes.length > 0 && selected === boxes.length;
  $('selectAllUploads').indeterminate = selected > 0 && selected < boxes.length;
}

async function deleteSelectedUploads() {
  if (!canWriteData) return;
  const selected = new Set([...document.querySelectorAll('.upload-select:checked')].map(box => box.value));
  if (!selected.size) return;
  const count = selected.size;
  if (!confirm(`Delete ${count} selected report${count === 1 ? '' : 's'}? Flights only found in those reports will be removed. Flights also found in other reports will be kept. This cannot be undone.`)) return;
  const previousAll = JSON.parse(JSON.stringify(all)), previousSources = sources.slice();
  $('uploadManager').close();
  showOperationProgress({
    eyebrow:'DELETION IN PROGRESS',
    title:'Deleting reports...',
    message:`Removing ${count} selected report${count === 1 ? '' : 's'} from the shared dashboard.`
  });
  const sourceById = new Map(sources.map(source => [source.id, source]));
  sources = sources.filter(source => !selected.has(source.id));
  all = all.flatMap(record => {
    const remaining = (record.sources || []).filter(id => !selected.has(id));
    if (!remaining.length) return [];
    record.sources = remaining;
    selected.forEach(id => { if (record.sourceRows) delete record.sourceRows[id]; });
    const chronological = remaining.slice().sort((a, b) => {
      const left = sourceById.get(a), right = sourceById.get(b);
      return (left && left.importedAt || '').localeCompare(right && right.importedAt || '');
    });
    const baseId = chronological[0];
    const base = record.sourceRows && record.sourceRows[baseId];
    if (base) Object.assign(record, base);
    const latestWithDelay = chronological.slice().reverse().find(id => {
      const row = record.sourceRows && record.sourceRows[id];
      return row && (row.dep || row.arr);
    });
    const delayedRow = latestWithDelay && record.sourceRows[latestWithDelay];
    if (delayedRow) { record.dep = delayedRow.dep || ''; record.arr = delayedRow.arr || ''; }
    record.sources = remaining;
    return [record];
  });
  if (!(await saveStore())) {
    all = previousAll; sources = previousSources; renderUploadList(); refresh('');
    showOperationResult({
      success:false,
      eyebrow:'DELETION NOT COMPLETED',
      title:'Reports were not deleted',
      message:'The changes could not be saved. Check the Supabase notification and try again.',
      summary:[['Reports selected', count]],
      issues:['No report data was removed from the shared database.']
    });
    return;
  }
  refresh('Removed ' + count + ' report' + (count === 1 ? '' : 's') + '. ');
  showOperationResult({
    success:true,
    eyebrow:'DELETION COMPLETE',
    title:'Reports deleted',
    message:'The selected reports were removed. Flights also included in another report were kept.',
    summary:[['Reports deleted', count], ['Flights removed', previousAll.length - all.length], ['Flights remaining', all.length]]
  });
}

$('manageUploads').addEventListener('click', () => { renderUploadList(); $('uploadManager').showModal(); });
$('closeUploadManager').addEventListener('click', () => $('uploadManager').close());
$('uploadList').addEventListener('change', updateUploadSelection);
$('selectAllUploads').addEventListener('change', e => {
  document.querySelectorAll('.upload-select').forEach(box => { box.checked = e.target.checked; });
  updateUploadSelection();
});
$('deleteUploads').addEventListener('click', deleteSelectedUploads);

$('clear').addEventListener('click', async () => {
  if (!canWriteData) return;
  if (!confirm('Remove all flight data from the shared team database? This cannot be undone.')) return;
  const previousAll = all, previousSources = sources;
  showOperationProgress({
    eyebrow:'CLEARING DATA',
    title:'Clearing shared data...',
    message:'Removing all flights and uploaded report records from the shared dashboard.'
  });
  all = []; sources = [];
  if (!(await saveStore())) {
    all = previousAll; sources = previousSources; refresh('');
    showOperationResult({
      success:false,
      eyebrow:'CLEAR NOT COMPLETED',
      title:'Shared data was not cleared',
      message:'The changes could not be saved. Check the Supabase notification and try again.',
      summary:[['Flights retained', all.length], ['Reports retained', sources.length]],
      issues:['No shared data was removed.']
    });
    return;
  }
  refresh('');
  showOperationResult({
    success:true,
    eyebrow:'CLEAR COMPLETE',
    title:'Shared data cleared',
    message:'All flight data and uploaded report records have been removed from the shared dashboard.',
    summary:[['Flights removed', previousAll.length], ['Reports removed', previousSources.length]]
  });
});
$('export').addEventListener('click', () => {
  if (!all.length) return;
  const head = ['Report Date','A/C Type','Flight No','From','To','Captain','Captain Name','FO','FO Name','OFP Burn Off','Actual Burn Off','Fuel Saves','Delay Reason (Dep)','Delay Reason (Arr)'];
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = [head.join(',')].concat(all.slice().sort((a, b) => a.date.localeCompare(b.date)).map(r =>
    [r.date, r.ac, r.flt, r.from, r.to, r.capt, r.captName, r.fo, r.foName, r.ofp, r.act, r.saves, r.dep || '', r.arr || ''].map(q).join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], {type:'text/csv'}));
  a.download = 'fuel-data-merged.csv'; a.click();
});

$('exportAtrPdf').addEventListener('click', () => {
  document.body.classList.add('atr-export-only');
  window.print();
});

$('exportAtrPng').addEventListener('click', async () => {
  const button = $('exportAtrPng');
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Preparing PNG...';
  try {
    if (typeof html2canvas !== 'function') throw new Error('The image export tool did not load. Refresh the page and try again.');
    const canvas = await html2canvas($('atrWeeklyDashboard'), {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      onclone(clonedDocument) {
        const actions = clonedDocument.querySelector('.atr-export-actions');
        if (actions) actions.remove();
      }
    });
    const link = document.createElement('a');
    const fleet = $('atrAircraftName').textContent.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'fleet';
    const week = $('atrWeekNumber').textContent.replace(/\D/g, '') || 'latest';
    link.download = 'weekly-fuel-savings-' + fleet + '-week-' + week + '.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  } catch (error) {
    alert('Could not export the weekly dashboard as a PNG image: ' + error.message);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
});

$('downloadHtml').addEventListener('click', async () => {
  const button = $('downloadHtml');
  button.disabled = true;
  button.textContent = 'Preparing report...';
  try {
    const fetchText = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load ' + url + ' (HTTP ' + response.status + ').');
      return response.text();
    };
    const fetchDataUrl = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load ' + url + ' (HTTP ' + response.status + ').');
      const blob = await response.blob();
      const reader = new FileReader();
      const result = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('Could not read image ' + url + '.'));
        reader.readAsDataURL(blob);
      });
      return result;
    };
    const [css, chartSource, imageExportSource, appSource, logoDataUrl, orangeLogoDataUrl, aircraftDataUrl] = await Promise.all([
      fetchText(new URL('style.css', location.href)),
      fetchText('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'),
      fetchText('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'),
      fetchText(new URL('app.js', location.href)),
      fetchDataUrl(new URL('firefly-logo.png', location.href)),
      fetchDataUrl(new URL('firefly-logo-orange.png', location.href)),
      fetchDataUrl(new URL('firefly-aircraft.png', location.href))
    ]);
    const copy = document.documentElement.cloneNode(true);
    const copyHead = copy.querySelector('head');
    const copyBody = copy.querySelector('body');
    copyBody.classList.add('report-only');
    copy.querySelectorAll('#syncData, #signOut').forEach(el => el.remove());
    copy.querySelector('.upload-card').remove();
    copy.querySelector('#uploadManager').remove();
    copy.querySelector('.topbar-note').textContent = 'VIEW-ONLY REPORT · ' + new Date().toLocaleDateString('en-GB');
    copy.querySelector('.metric-note').textContent += ' This shared file is a read-only dashboard with embedded flight data.';
    copy.querySelectorAll('.download-html, .print-button').forEach(el => el.remove());
    copy.querySelectorAll('link[rel="stylesheet"], script').forEach(el => el.remove());
    copy.querySelector('.brand-logo').src = logoDataUrl;
    copy.querySelector('.atr-dashboard-logo').src = orangeLogoDataUrl;

    const style = document.createElement('style');
    const standaloneCss = css.replace(/url\((["']?)firefly-aircraft\.png\1\)/g, 'url("' + aircraftDataUrl + '")');
    style.textContent = standaloneCss + '\nbody.report-only .table-wrap, body.report-only .scroll { max-height: none; overflow: visible; }';
    copyHead.append(style);

    const reportFlights = all.map(({sources, sourceRows, ...record}) => record);
    const data = document.createElement('script');
    data.type = 'application/json';
    data.id = 'fuel-report-data';
    data.textContent = JSON.stringify(reportFlights).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
    copyBody.append(data);

    const chart = document.createElement('script');
    chart.textContent = chartSource;
    copyHead.append(chart);

    const imageExport = document.createElement('script');
    imageExport.textContent = imageExportSource;
    copyHead.append(imageExport);

    const app = document.createElement('script');
    app.textContent = appSource;
    copyBody.append(app);

    const html = '<!DOCTYPE html>\n' + copy.outerHTML;
    const url = URL.createObjectURL(new Blob([html], {type:'text/html'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fuel-dashboard-' + ($('month').value || 'report') + '.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    alert('Could not create the view-only HTML report: ' + error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Download view-only HTML';
  }
});
}

// ---------- refresh ----------
function refresh(msg) {
  const status = $('status');
  const cacheMessage = localCacheWarning ? 'Browser cache is full or unavailable; Supabase remains the shared source of truth. ' : '';
  const dates = all.length ? all.map(r => r.date).sort() : [];
  if (status) {
    status.classList.toggle('cache-warning', localCacheWarning);
    status.textContent = cacheMessage + (!dates.length ? 'No data loaded yet.' : (msg || '') + 'Stored: ' + all.length.toLocaleString() + ' flights, ' + fmtDay(dates[0]) + ' to ' + fmtDay(dates[dates.length - 1]) + '.');
  }
  if (!dates.length) {
    $('report').classList.add('hidden'); return;
  }
  const prevAc = $('ac').value, prevMonth = $('month').value;
  const acs = [...new Set(all.map(r => r.ac))].sort();
  $('ac').innerHTML = acs.map(a => `<option>${esc(a)}</option>`).join('') + (acs.length > 1 ? '<option value="*">All aircraft</option>' : '');
  if (prevAc && [...$('ac').options].some(o => o.value === prevAc)) $('ac').value = prevAc;
  $('report').classList.remove('hidden');
  render(prevMonth);
}
['ac','month','minFlights'].forEach(id => $(id).addEventListener('input', () => render($('month').value)));
window.addEventListener('resize', fitWeeklyTable);
window.addEventListener('beforeprint', () => {
  Object.values(charts).forEach(chart => chart.resize());
  document.querySelectorAll('.scroll, .table-wrap').forEach(el => { el.dataset.screenMaxHeight = el.style.maxHeight; el.style.maxHeight = 'none'; });
});
window.addEventListener('afterprint', () => {
  Object.values(charts).forEach(chart => chart.resize());
  document.querySelectorAll('.scroll, .table-wrap').forEach(el => { el.style.maxHeight = el.dataset.screenMaxHeight || ''; delete el.dataset.screenMaxHeight; });
  document.body.classList.remove('atr-export-only');
});

function draw(id, type, labels, values, opts = {}) {
  if (charts[id]) charts[id].destroy();
  const horiz = opts.horizontal;
  const colors = opts.colors || values.map(v => v < 0 ? '#c55147' : '#c65d16');
  const datasets = [{
    label: opts.trendline ? (opts.seriesLabel || 'Fuel savings') : undefined,
    data: values,
    borderColor: type === 'line' ? '#a64913' : colors,
    backgroundColor: type === 'line' ? 'rgba(198, 93, 22, .13)' : colors,
    borderWidth: type === 'line' ? 2.5 : 0,
    borderRadius: type === 'bar' ? (opts.trendline ? 8 : 5) : 0,
    borderSkipped: false,
    fill: type === 'line',
    tension: .35,
    pointRadius: type === 'line' ? 3 : 0,
    pointHoverRadius: 5,
    pointBackgroundColor: '#ffffff',
    pointBorderColor: '#a64913',
    pointBorderWidth: 2,
    maxBarThickness: opts.trendline ? 46 : horiz ? 22 : 34
  }];
  if (opts.trendline && values.length > 1) {
    const meanX = (values.length - 1) / 2;
    const meanY = values.reduce((total, value) => total + value, 0) / values.length;
    const variance = values.reduce((total, _, i) => total + Math.pow(i - meanX, 2), 0);
    const slope = variance ? values.reduce((total, value, i) => total + (i - meanX) * (value - meanY), 0) / variance : 0;
    const trend = values.map((_, i) => meanY + slope * (i - meanX));
    datasets.push({
      type: 'line',
      label: 'Linear trend',
      data: trend,
      borderColor: '#7f3b13',
      backgroundColor: '#7f3b13',
      borderWidth: 2.5,
      borderDash: [7, 5],
      pointStyle: 'circle',
      pointRadius: 0,
      pointHoverRadius: 4,
      pointBackgroundColor: '#7f3b13',
      pointBorderColor: '#ffffff',
      pointBorderWidth: 1,
      fill: false,
      tension: 0,
      order: 0
    });
  }
  charts[id] = new Chart($(id), {
    type,
    data: {labels, datasets},
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: horiz ? 'y' : 'x',
      layout: {padding: {top: 2, right: 8, bottom: 0, left: 2}},
      plugins: {
        legend: {
          display: !!opts.trendline && values.length > 1,
          position: 'top',
          align: 'end',
          labels: {color:'#79685f', usePointStyle:true, pointStyle:'circle', boxWidth:8, boxHeight:8, padding:12, font:{size:10}}
        },
        tooltip: {
          backgroundColor: '#492713',
          titleColor: '#ffffff',
          bodyColor: '#ffead7',
          padding: 11,
          cornerRadius: 8,
          displayColors: false,
          callbacks: {
            label: c => {
              const value = c.parsed[horiz ? 'x' : 'y'];
              if (opts.count) return Math.round(value).toLocaleString() + (value === 1 ? ' flight' : ' flights');
              const label = c.dataset.label === 'Linear trend' ? 'Linear trend: ' : (opts.valueLabel || 'Fuel saved: ');
              return label + value.toFixed(1) + (opts.unit === 'kg' ? ' kg' : '%');
            }
          }
        }
      },
      scales: {
        x: {
          reverse: false,
          grid: {display: horiz, color: '#f2e7dc', drawBorder: false},
          border: {display: false},
          ticks: {
            color: '#79685f',
            precision: opts.count ? 0 : undefined,
            font: {size: 10},
            callback: function(value) {
              if (!horiz) return this.getLabelForValue(value);
              return opts.count ? value : opts.unit === 'kg' ? Number(value).toLocaleString() : value + '%';
            }
          }
        },
        y: {
          reverse: horiz,
          grid: {display: !horiz, color: '#f2e7dc', drawBorder: false},
          border: {display: false},
          ticks: {
            color: '#79685f',
            precision: opts.count && !horiz ? 0 : undefined,
            font: {size: 10},
            callback: function(value) {
              if (horiz) return this.getLabelForValue(value);
              return opts.count ? value : opts.unit === 'kg' ? Number(value).toLocaleString() : value + '%';
            }
          }
        }
      }
    }
  });
}

function rankTable(map, nameFn, min) {
  const rows = [...map.entries()]
    .map(([id, l]) => ({name:nameFn(l[0]) || id, n:l.length, avg:sum(l, r => r.saves) / l.length}))
    .filter(r => r.n >= min && String(r.name).trim().toUpperCase() !== '#N/A')
    .sort((a, b) => b.avg - a.avg);
  return rows;
}

function drawYearBreakdown(year, flights) {
  const saved = sum(flights, r => r.saves), planned = sum(flights, r => r.ofp);
  const actual = sum(flights, r => r.act);
  const hasSavings = saved >= 0;
  const values = hasSavings ? [actual, saved] : [planned, -saved];
  const labels = hasSavings ? ['Actual fuel burn', 'Fuel saved'] : ['Planned fuel burn', 'Fuel over plan'];
  const colors = hasSavings ? ['#c65d16', '#f2a541'] : ['#c65d16', '#ad481d'];
  const total = values.reduce((a, b) => a + b, 0);
  if (charts.chYear) charts.chYear.destroy();
  $('yearChartCaption').textContent = year + (saved >= 0 ? ' · ' + f1(pct(flights)) + ' saved' : ' · ' + f1(Math.abs(pct(flights))) + ' over plan');
  charts.chYear = new Chart($('chYear'), {
    type: 'doughnut',
    data: {labels, datasets: [{data:values, backgroundColor:colors, borderColor:'#ffffff', borderWidth:4, hoverOffset:8}]},
    options: {
      responsive:true,
      maintainAspectRatio:false,
      cutout:'66%',
      layout:{padding:4},
      plugins:{
        legend:{position:'bottom', labels:{color:'#79685f', usePointStyle:true, pointStyle:'circle', boxWidth:9, boxHeight:9, padding:16, font:{size:10}}},
        tooltip:{
          backgroundColor:'#492713', titleColor:'#ffffff', bodyColor:'#ffead7', padding:11, cornerRadius:8,
          callbacks:{label:c => c.label + ': ' + kg(c.parsed) + ' kg (' + (total ? (c.parsed / total * 100).toFixed(1) : '0.0') + '%)'}
        }
      }
    },
    plugins:[{
      id:'year-center-label',
      afterDraw(chart) {
        const area = chart.chartArea;
        if (!area) return;
        const ctx = chart.ctx, x = (area.left + area.right) / 2, y = (area.top + area.bottom) / 2;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#2b211b';
        ctx.font = '700 17px Segoe UI, Arial, sans-serif';
        ctx.fillText(year, x, y);
        ctx.fillStyle = '#79685f';
        ctx.font = '9px Segoe UI, Arial, sans-serif';
        ctx.fillText('REPORTING YEAR', x, y + 15);
        ctx.restore();
      }
    }]
  });
}

function drawQuarterBurn(quarters) {
  if (charts.chQuarter) charts.chQuarter.destroy();
  charts.chQuarter = new Chart($('chQuarter'), {
    type:'bar',
    data:{
      labels:quarters.map(([period]) => period.replace(/^(\d{4})-Q(\d)$/, 'Q$2 $1')),
      datasets:[
        {label:'Planned burn (OFP)', data:quarters.map(([, flights]) => sum(flights, r => r.ofp)), backgroundColor:'#c65d16', borderRadius:5, maxBarThickness:30},
        {label:'Actual burn', data:quarters.map(([, flights]) => sum(flights, r => r.act)), backgroundColor:'#f2a541', borderRadius:5, maxBarThickness:30}
      ]
    },
    options:{
      responsive:true,
      maintainAspectRatio:false,
      layout:{padding:{top:2, right:8, bottom:0, left:2}},
      plugins:{
        legend:{position:'top', align:'end', labels:{color:'#79685f', usePointStyle:true, pointStyle:'rectRounded', boxWidth:9, boxHeight:9, padding:12, font:{size:10}}},
        tooltip:{
          backgroundColor:'#492713', titleColor:'#ffffff', bodyColor:'#ffead7', padding:11, cornerRadius:8,
          callbacks:{label:c => c.dataset.label + ': ' + kg(c.parsed.y) + ' kg'}
        }
      },
      scales:{
        x:{grid:{display:false}, border:{display:false}, ticks:{color:'#79685f', font:{size:10}}},
        y:{
          beginAtZero:true,
          title:{display:true, text:'Fuel burn (kg)', color:'#79685f', font:{size:10}},
          grid:{color:'#f2e7dc', drawBorder:false},
          border:{display:false},
          ticks:{color:'#79685f', font:{size:10}, callback:value => Number(value).toLocaleString()}
        }
      }
    }
  });
}

function rankHtml(rows) {
  if (!rows.length) return '<p class="hint">No crew with enough flights. Lower "Min. flights per crew".</p>';
  return '<table><tr><th>#</th><th>Name</th><th class="n">Avg fuel saved (kg / flight)</th></tr>' +
    rows.map((r, i) => `<tr class="${i === 0 ? 'best' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td class="n">${kg(r.avg)}</td></tr>`).join('') + '</table>';
}

function renderAtrWeeklyDashboard(data, acSel) {
  const dashboard = $('atrWeeklyDashboard');
  if (!data.length) {
    dashboard.classList.add('hidden');
    if (charts.chAtrWeek) { charts.chAtrWeek.destroy(); delete charts.chAtrWeek; }
    return;
  }

  const weeks = [...group(data, r => weekStart(r.date, 1)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (!weeks.length) return;

  const [latestStart, latestFlights] = weeks[weeks.length - 1];
  const previous = weeks[weeks.length - 2] || null;
  const weekNumber = isoWeek(latestStart);
  const actualBurn = sum(latestFlights, r => r.act);
  const plannedBurn = sum(latestFlights, r => r.ofp);
  const totalSavings = plannedBurn - actualBurn;
  const weekSavings = plannedBurn ? totalSavings / plannedBurn * 100 : 0;

  dashboard.classList.remove('hidden');
  $('atrAircraftName').textContent = acSel === '*' ? 'All aircraft' : acSel;
  $('atrWeekNumber').textContent = 'Week ' + weekNumber;
  $('atrWeekRange').textContent = fmtWeekRange(latestStart);
  $('atrTotalSavings').textContent = kg(totalSavings);
  $('atrAverageBurn').textContent = kg(latestFlights.length ? actualBurn / latestFlights.length : 0);
  $('atrWeekSavings').textContent = f1(weekSavings);
  $('atrActualBurn').textContent = kg(actualBurn);

  const chartEntries = previous ? [previous, [latestStart, latestFlights]] : [[latestStart, latestFlights]];
  const chartLabels = chartEntries.map(([start]) => 'Week ' + isoWeek(start));
  const chartValues = chartEntries.map(([, flights]) => {
    const planned = sum(flights, r => r.ofp);
    return planned ? (planned - sum(flights, r => r.act)) / planned * 100 : 0;
  });
  document.querySelector('.atr-week-chart h3').textContent =
    previous ? 'Week ' + isoWeek(previous[0]) + ' vs Week ' + weekNumber : 'Week ' + weekNumber;

  if (charts.chAtrWeek) charts.chAtrWeek.destroy();
  charts.chAtrWeek = new Chart($('chAtrWeek'), {
    type: 'bar',
    data: {
      labels: chartLabels,
      datasets: [{
        data: chartValues,
        backgroundColor: '#c65d16',
        borderRadius: 28,
        borderSkipped: false,
        barPercentage: 0.84,
        categoryPercentage: 0.72
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {padding: {top: 28, right: 4, bottom: 0, left: 4}},
      plugins: {
        legend: {display: false},
        tooltip: {
          backgroundColor: '#492713',
          titleColor: '#ffffff',
          bodyColor: '#ffead7',
          callbacks: {label: c => f1(c.parsed.y)}
        }
      },
      scales: {
        x: {grid: {display: false}, border: {display: false}, ticks: {color: '#2b211b', font: {size: 12}}},
        y: {
          beginAtZero: true,
          suggestedMax: Math.max(20, ...chartValues.map(v => v + 3)),
          border: {display: false},
          grid: {color: '#ece5df'},
          ticks: {stepSize: 5, color: '#79685f', callback: value => value}
        }
      }
    },
    plugins: [{
      id: 'atr-week-values',
      afterDatasetsDraw(chart) {
        const ctx = chart.ctx;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = '#2b211b';
        ctx.font = '700 13px Segoe UI, Arial, sans-serif';
        chart.getDatasetMeta(0).data.forEach((bar, i) => {
          ctx.fillText(chart.data.datasets[0].data[i].toFixed(1), bar.x, bar.y - 8);
        });
        ctx.restore();
      }
    }]
  });
}

function fitWeeklyTable() {
  const container = $('tblWeek'), table = container.querySelector('.weekly-table');
  if (!table) return;
  const visibleRows = [...table.rows].slice(0, 13);
  const rowsHeight = visibleRows.reduce((height, row) => height + row.getBoundingClientRect().height, 0);
  container.style.maxHeight = Math.ceil(rowsHeight + parseFloat(getComputedStyle(container).borderTopWidth || 0)) + 'px';
}

function render(wantMonth) {
  const acSel = $('ac').value, startDow = 1, min = Math.max(1, +$('minFlights').value || 1);
  const data = all.filter(r => acSel === '*' || r.ac === acSel);
  const months = [...new Set(data.map(r => r.date.slice(0, 7)))].sort();
  $('month').innerHTML = months.map(m => `<option value="${m}">${fmtMonth(m)}</option>`).join('');
  const month = months.includes(wantMonth) ? wantMonth : months[months.length - 1];
  $('month').value = month;
  $('printContext').textContent = (acSel === '*' ? 'All aircraft' : acSel || 'All aircraft') + ' · ' + fmtMonth(month) + ' · Generated ' + new Date().toLocaleDateString('en-GB');
  const mData = data.filter(r => r.date.slice(0, 7) === month);

  // KPIs
  const capts = rankTable(group(mData, r => r.capt), r => r.captName, min), fos = rankTable(group(mData, r => r.fo), r => r.foName, min);
  const over = mData.filter(r => r.saves < 0).length;
  const totalSaves = sum(mData, r => r.saves);
  $('kpis').innerHTML = [
    ['Planned fuel', kg(sum(mData, r => r.ofp)) + ' kg', 'Total OFP burn for selected flights'],
    ['Actual fuel burn', kg(sum(mData, r => r.act)) + ' kg', 'Fuel recorded as used'],
    ['Net fuel saved', kg(totalSaves) + ' kg', 'Planned minus actual burn', totalSaves >= 0 ? 'primary' : 'alert'],
    ['Fuel saved', f1(pct(mData)), 'Weighted by planned fuel burn', pct(mData) >= 0 ? 'primary' : 'alert'],
    ['Flights analyzed', mData.length.toLocaleString(), 'Flights in selected month'],
    ['Over flight plan', over + ' (' + (mData.length ? (over / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with negative fuel savings', over ? 'alert' : ''],
    ...(mData.some(r => r.dep) || mData.some(r => r.arr) ? [
      ['Delayed departures', mData.filter(r => r.dep).length + ' (' + (mData.length ? (mData.filter(r => r.dep).length / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with a departure delay code'],
      ['Delayed arrivals', mData.filter(r => r.arr).length + ' (' + (mData.length ? (mData.filter(r => r.arr).length / mData.length * 100).toFixed(0) : 0) + '%)', 'Flights with an arrival delay code']] : [])
  ].map(([a, b, detail, emphasis]) => `<article class="kpi ${emphasis ? 'kpi-' + emphasis : ''}"><small>${a}</small><b>${esc(b)}</b><em>${detail}</em></article>`).join('');

  // Best Captain / Best Co-pilot (separate cards)
  const bestCard = (title, r) => `<div class="bc"><small>${title} - ${fmtMonth(month)}</small>` + (r
    ? `<b>${esc(r.name)}</b><div>Avg fuel saved: <strong>${kg(r.avg)} kg</strong> per flight</div>`
    : '<b>-</b><div class="hint">No crew with enough flights</div>') + '</div>';
  $('bestCards').innerHTML = bestCard('BEST CAPTAIN', capts[0]) + bestCard('BEST CO-PILOT', fos[0]);

  // Delay summary
  const dsum = (list, field) => {
    const withD = list.filter(r => r[field]);
    const rows = [...group(withD, r => delayLabel(r[field])).entries()].map(([k, l]) => {
      const c = {}; l.forEach(r => c[r[field]] = (c[r[field]] || 0) + 1);
      return {k, n:l.length, avg:sum(l, r => r.saves) / l.length, ex:Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]};
    }).sort((a, b) => b.n - a.n);
    return {total:withD.length, rows};
  };
  [['Dep', 'dep', 'Departure'], ['Arr', 'arr', 'Arrival']].forEach(([id, f, label]) => {
    const s = dsum(mData, f);
    if (!all.some(r => r.dep || r.arr)) {
      $('sum' + id).textContent = 'No delay data yet. Upload a report that has the columns "Delay Reason (Dep)" and "Delay Reason (Arr)".';
      $('tbl' + id).innerHTML = ''; if (charts['ch' + id]) { charts['ch' + id].destroy(); delete charts['ch' + id]; } return;
    }
    $('sum' + id).textContent = label + ' delays: ' + s.total + ' of ' + mData.length + ' flights (' + (mData.length ? (s.total / mData.length * 100).toFixed(1) : 0) + '%).';
    $('tbl' + id).innerHTML = s.rows.length ? '<table><tr><th>Code / reason</th><th>Detail (most common)</th><th class="n">Flights</th><th class="n">% of delays</th><th class="n">Avg fuel saved (kg)</th></tr>' +
      s.rows.map(r => `<tr><td>${esc(r.k)}</td><td>${r.ex !== r.k ? esc(r.ex) : ''}</td><td class="n">${r.n}</td><td class="n">${(r.n / s.total * 100).toFixed(0)}%</td><td class="n">${sgn(r.avg)}</td></tr>`).join('') + '</table>'
      : '<p class="hint">No ' + label.toLowerCase() + ' delays recorded this month.</p>';
    const t10 = s.rows.slice(0, 10);
    draw('ch' + id, 'bar', t10.map(r => r.k), t10.map(r => r.n), {count:true, horizontal:true});
  });

  // Weekly
  const allWk = [...group(data, r => weekStart(r.date, startDow)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const weekOffset = Math.max(0, allWk.length - 10);
  const chartWk = allWk.slice(weekOffset);
  const chartWp = chartWk.map(([, l]) => pct(l));
  const allWp = allWk.map(([, l]) => pct(l));
  const best = Math.max(...allWp), worst = Math.min(...allWp);
  $('tblWeek').innerHTML = '<table class="weekly-table"><tr><th>Week</th><th>Date range</th><th class="n">% saved</th><th class="n">vs prev.</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
    allWk.map(([k, l], i) => {
      const previousStart = utc(k);
      previousStart.setUTCDate(previousStart.getUTCDate() - 7);
      const previousWeek = allWk[i - 1];
      const d = previousWeek && previousWeek[0] === previousStart.toISOString().slice(0, 10) ? allWp[i] - allWp[i - 1] : null;
      const dh = d == null ? '-' : `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲ +' : '▼ '}${d.toFixed(1)}%</span>`;
      return `<tr class="${allWp.length > 1 && allWp[i] === best ? 'best' : ''}"><td>Week ${isoWeek(k)}</td><td>${fmtWeekRange(k)}</td><td class="n">${f1(allWp[i])}${allWp.length > 1 && allWp[i] === worst ? ' ⚠' : ''}</td><td class="n">${dh}</td><td class="n">${kg(sum(l, r => r.ofp))}</td><td class="n">${kg(sum(l, r => r.act))}</td><td class="n">${kg(sum(l, r => r.saves))}</td><td class="n">${l.length}</td></tr>`;
    }).join('') + '</table>';
  fitWeeklyTable();
  draw('chWeek', 'line', chartWk.map(([k]) => 'Week ' + isoWeek(k)), chartWp);
  renderAtrWeeklyDashboard(data, acSel);

  // Monthly
  const mo = [...group(data, r => r.date.slice(0, 7)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  $('tblMonth').innerHTML = '<table><tr><th>Month</th><th class="n">% saved</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
    mo.map(([k, l]) => `<tr><td>${fmtMonth(k)}</td><td class="n">${f1(pct(l))}</td><td class="n">${kg(sum(l, r => r.ofp))}</td><td class="n">${kg(sum(l, r => r.act))}</td><td class="n">${kg(sum(l, r => r.saves))}</td><td class="n">${l.length}</td></tr>`).join('') + '</table>';
  draw('chMonth', 'bar', mo.map(m => fmtMonth(m[0])), mo.map(m => pct(m[1])), {trendline:true, seriesLabel:'Monthly savings'});

  const quarters = [...group(data, r => {
    const monthNumber = Number(r.date.slice(5, 7));
    return r.date.slice(0, 4) + '-Q' + Math.ceil(monthNumber / 3);
  }).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const years = [...group(data, r => r.date.slice(0, 4)).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const renderFuelPeriod = (tableId, entries, periodLabel) => {
    $(tableId).innerHTML = '<table><tr><th>' + periodLabel + '</th><th class="n">% saved</th><th class="n">Total OFP (kg)</th><th class="n">Actual burn (kg)</th><th class="n">Fuel saved (kg)</th><th class="n">Flights</th></tr>' +
      entries.map(([period, flights]) => {
        const label = periodLabel === 'Quarter' ? period.replace(/^(\d{4})-Q(\d)$/, 'Q$2 $1') : period;
        return `<tr><td>${label}</td><td class="n">${f1(pct(flights))}</td><td class="n">${kg(sum(flights, r => r.ofp))}</td><td class="n">${kg(sum(flights, r => r.act))}</td><td class="n">${kg(sum(flights, r => r.saves))}</td><td class="n">${flights.length}</td></tr>`;
      }).join('') + '</table>';
  };
  renderFuelPeriod('tblQuarter', quarters, 'Quarter');
  renderFuelPeriod('tblYear', years, 'Year');
  drawQuarterBurn(quarters);
  const latestYear = years[years.length - 1];
  drawYearBreakdown(latestYear[0], latestYear[1]);

  // Rankings
  $('tblCapt').innerHTML = rankHtml(capts); $('tblFo').innerHTML = rankHtml(fos);
  const top = rows => rows.slice(0, 10);
  draw('chCapt', 'bar', top(capts).map(r => r.name), top(capts).map(r => r.avg), {horizontal:true, unit:'kg', valueLabel:'Avg fuel saved: '});
  draw('chFo', 'bar', top(fos).map(r => r.name), top(fos).map(r => r.avg), {horizontal:true, unit:'kg', valueLabel:'Avg fuel saved: '});

  // Best per month
  $('tblBest').innerHTML = '<table><tr><th>Month</th><th>Best Captain</th><th class="n">Avg fuel saved (kg / flight)</th><th>Best Co-pilot</th><th class="n">Avg fuel saved (kg / flight)</th></tr>' +
    months.map(m => {
      const l = data.filter(r => r.date.slice(0, 7) === m);
      const c = rankTable(group(l, r => r.capt), r => r.captName, min)[0], p = rankTable(group(l, r => r.fo), r => r.foName, min)[0];
      return `<tr><td>${fmtMonth(m)}</td><td>${c ? esc(c.name) : '-'}</td><td class="n">${c ? kg(c.avg) : '-'}</td><td>${p ? esc(p.name) : '-'}</td><td class="n">${p ? kg(p.avg) : '-'}</td></tr>`;
    }).join('') + '</table>';

  // Worst flights
  const worstFl = mData.filter(r => r.saves < 0).sort((a, b) => a.saves - b.saves).slice(0, 15);
  $('tblOver').innerHTML = worstFl.length ? '<table><tr><th>Date</th><th>Flight</th><th>Route</th><th>Captain</th><th>FO</th><th class="n">OFP</th><th class="n">Actual</th><th class="n">Over (kg)</th><th>Delay reason (Dep)</th><th>Delay reason (Arr)</th></tr>' +
    worstFl.map(r => `<tr><td>${fmtDay(r.date)}</td><td>${esc(r.flt)}</td><td>${esc(r.from)}-${esc(r.to)}</td><td>${esc(r.captName)}</td><td>${esc(r.foName)}</td><td class="n">${r.ofp}</td><td class="n">${r.act}</td><td class="n down">${sgn(r.saves)}</td><td>${esc(r.dep) || '-'}</td><td>${esc(r.arr) || '-'}</td></tr>`).join('') + '</table>'
    : '<p class="hint">No flights burned more than the flight plan this month.</p>';
}

if (reportOnly) {
  loadStore();
  refresh('');
} else {
  initializeTeamCloud();
}
