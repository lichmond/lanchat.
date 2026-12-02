// lanchat. client
const $ = (id) => document.getElementById(id);
const normId = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtId = (id) => `${id.slice(0, 3)}-${id.slice(3)}`;
const STORE_KEY = 'lanchat.me';
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/; // keep in sync with server.js
const USERNAME_RULE = 'Usernames are 3 to 20 characters: letters, numbers, _ or -.';

let me = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); // { id, secret, username, name, avatar }
const chats = new Map();  // peerId -> { id, name, avatar, online, last, unread }
let current = null;       // peerId of the open conversation
let shownIds = new Set(); // message ids already rendered in the open conversation
let lastDay = '';
let events = null;
let myIp = null;

// ---------- API ----------
async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-id': me?.id || '', 'x-secret': me?.secret || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function saveMe() { localStorage.setItem(STORE_KEY, JSON.stringify(me)); }

// ---------- small helpers ----------
function timeLabel(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function dayLabel(ts) {
  const d = new Date(ts), today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function listTime(ts) {
  return new Date(ts).toDateString() === new Date().toDateString()
    ? timeLabel(ts)
    : new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2400);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The Clipboard API needs HTTPS or localhost; fall back for LAN addresses.
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.append(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
  }
}

function setAvatar(slotId, index, size) {
  $(slotId).replaceChildren(avatarEl(index, size));
}

// Shows an ID as two keycaps, K7Q - 2MX. The dash is real text, so selecting it copies "K7Q-2MX".
function setId(slotId, id) {
  const el = $(slotId);
  if (!id) return el.replaceChildren();
  const key = (text) => { const k = document.createElement('kbd'); k.textContent = text; return k; };
  const sep = document.createElement('span');
  sep.className = 'sep';
  sep.textContent = '-';
  el.replaceChildren(key(id.slice(0, 3)), sep, key(id.slice(3)));
}

// ---------- startup ----------
async function start() {
  if (!me) return showSetup('new');
  try {
    const data = await call('GET', '/api/me');
    Object.assign(me, { username: data.username, name: data.name, avatar: data.avatar });
    myIp = data.ip;
    saveMe();
    enterApp();
    // Older accounts: choose a username first, then set a password if they have none.
    pendingSetPassword = !data.hasPassword;
    if (!data.username) showSetUsername();
    else if (pendingSetPassword) showSetPassword();
  } catch (e) {
    if (e.status === 401) loggedOut('Your session has ended. Please log in again.');
    else setTimeout(start, 2000); // server not reachable yet; keep trying
  }
}

function showSetup(tab) {
  $('app').hidden = true;
  $('setup').hidden = false;
  switchTab(tab);
}

function switchTab(tab) {
  const login = tab === 'login';
  $('tab-new').classList.toggle('active', !login);
  $('tab-login').classList.toggle('active', login);
  $('signup-form').hidden = login;
  $('login-form').hidden = !login;
  $('login-error').hidden = true;
  $('signup-error').hidden = true;
  (login ? $('login-username') : $('signup-username')).focus();
}
$('tab-new').addEventListener('click', () => switchTab('new'));
$('tab-login').addEventListener('click', () => switchTab('login'));

function showError(el, text) {
  el.textContent = text;
  el.hidden = false;
}

// ----- create account -----
const signupFields = mountPasswordFields($('signup-password-fields'));

$('signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('signup-error');
  err.hidden = true;
  const username = $('signup-username').value.trim();
  const name = $('signup-name').value.trim();
  if (!USERNAME_RE.test(username)) return showError(err, USERNAME_RULE);
  if (!name) return showError(err, 'Please enter a display name.');
  const problem = signupFields.check();
  if (problem) return showError(err, problem);
  try {
    me = null;
    me = await call('POST', '/api/register', {
      username, name, password: signupFields.password, clue: signupFields.clue,
    });
    saveMe();
    $('signup-username').value = '';
    $('signup-name').value = '';
    signupFields.reset();
    enterApp();
    toast(`Account created. Your ID is ${fmtId(me.id)}`);
  } catch (e2) {
    showError(err, e2.status ? e2.message : 'Could not reach the server.');
  }
});

// ----- log in -----
bindShowToggle($('login-show'), $('login-password'));

// The clue belongs to one account, so hide it if the username is changed.
$('login-username').addEventListener('input', () => ($('login-clue').hidden = true));

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('login-error');
  err.hidden = true;
  const username = $('login-username').value.trim();
  const password = $('login-password').value;
  if (!username) return showError(err, 'Please enter your username.');
  if (!password) return showError(err, 'Please enter your password.');

  try {
    me = null;
    me = await call('POST', '/api/login', { username, password });
    saveMe();
    $('login-form').reset();
    $('login-clue').hidden = true;
    enterApp();
    toast(`Welcome back, ${me.name}`);
  } catch (e2) {
    $('login-password').value = '';
    const d = e2.data || {};

    if (e2.status === 410 && d.deleted) { // 10th wrong password: account is gone
      $('login-form').reset();
      $('login-clue').hidden = true;
      switchTab('new');
      showAttemptDialog('Account deleted',
        'The wrong password was entered 10 times in a row, so this account and all its messages have been ' +
        'permanently deleted. You can create a new account.', null);
      return;
    }

    if (e2.status === 401 && d.attempts) {
      const left = d.remaining;
      showError(err, `Wrong password. ${left} ${left === 1 ? 'attempt' : 'attempts'} left before this ` +
        'account is permanently deleted.');
      if (d.clue !== undefined) {
        $('login-clue-text').textContent = d.clue || 'No clue was set for this account.';
        $('login-clue').hidden = false;
      }
      if (d.attempts % 3 === 0) { // after 3, 6 and 9 wrong passwords
        showAttemptDialog(
          `${d.attempts} wrong passwords`,
          `The wrong password has been entered ${d.attempts} times in a row for this account. ` +
          `If it is entered wrong 10 times, the account and all its messages will be permanently deleted. ` +
          `You have ${left} ${left === 1 ? 'try' : 'tries'} left. There is no "forgot password" option.`,
          d.clue,
        );
      }
      return;
    }

    showError(err, e2.status ? e2.message : 'Could not reach the server.');
  }
});

function showAttemptDialog(title, text, clue) {
  $('attempt-title').textContent = title;
  $('attempt-text').textContent = text;
  $('attempt-clue').hidden = clue === undefined || clue === null;
  $('attempt-clue-text').textContent = clue || 'No clue was set for this account.';
  $('attempt-dialog').hidden = false;
  $('attempt-ok').focus();
}
$('attempt-ok').addEventListener('click', () => {
  $('attempt-dialog').hidden = true;
  if (!$('login-form').hidden) $('login-password').focus();
});

// ----- choose a username (accounts from before usernames existed) -----
let pendingSetPassword = false;

function showSetUsername() {
  $('setname-input').value = '';
  $('setname-error').hidden = true;
  $('setname-dialog').hidden = false;
  $('setname-input').focus();
}

$('setname-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('setname-error');
  err.hidden = true;
  const username = $('setname-input').value.trim();
  if (!USERNAME_RE.test(username)) return showError(err, USERNAME_RULE);
  try {
    const res = await call('POST', '/api/username', { username });
    me.username = res.username;
    saveMe();
    $('setname-dialog').hidden = true;
    if (!$('profile').hidden) renderProfile();
    if (pendingSetPassword) showSetPassword();
    else toast(`Username saved. Log in with ${res.username} from now on`);
  } catch (e2) {
    showError(err, e2.status ? e2.message : 'Could not reach the server.');
  }
});

// ----- set a password (accounts from before passwords existed) -----
let setpwFields = null;

function showSetPassword() {
  setpwFields = mountPasswordFields($('setpw-fields'));
  $('setpw-error').hidden = true;
  $('setpw-dialog').hidden = false;
  $('setpw-fields').querySelector('input').focus();
}

$('setpw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('setpw-error');
  err.hidden = true;
  const problem = setpwFields.check();
  if (problem) return showError(err, problem);
  try {
    await call('POST', '/api/password', { password: setpwFields.password, clue: setpwFields.clue });
    $('setpw-dialog').hidden = true;
    pendingSetPassword = false;
    setpwFields.reset();
    toast('Password saved');
  } catch (e2) {
    showError(err, e2.status ? e2.message : 'Could not reach the server.');
  }
});

function enterApp() {
  $('setup').hidden = true;
  $('app').hidden = false;
  renderMe();
  closePanes();
  connect();
}

function renderMe() {
  setAvatar('me-avatar', me.avatar, 'md');
  $('me-name').textContent = me.name;
  setId('me-id', me.id);
  setId('placeholder-id', me.id);
  $('placeholder-addr').textContent = location.origin;
}

$('placeholder-copy').addEventListener('click', async () => {
  await copyText(fmtId(me.id));
  toast(`Copied ${fmtId(me.id)}`);
});

// Clears everything local and returns to the log-in screen.
function loggedOut(message, tab = 'login') {
  if (events) { events.close(); events = null; }
  me = null;
  myIp = null;
  localStorage.removeItem(STORE_KEY);
  chats.clear();
  current = null;
  $('chat-list').textContent = '';
  $('messages').textContent = '';
  $('logout-dialog').hidden = true;
  $('delete-dialog').hidden = true;
  $('setpw-dialog').hidden = true;
  $('setname-dialog').hidden = true;
  pendingSetPassword = false;
  document.title = 'lanchat.';
  showSetup(tab);
  if (message) toast(message);
}

// If another tab logs out (or in as someone else), follow it.
window.addEventListener('storage', (e) => {
  if (e.key !== STORE_KEY) return;
  if (!e.newValue) { if (me) loggedOut(); }
  else if (!me || JSON.parse(e.newValue).id !== me.id) location.reload();
});

// ---------- live updates ----------
function connect() {
  if (events) events.close();
  const es = new EventSource(`/api/events?id=${encodeURIComponent(me.id)}&secret=${encodeURIComponent(me.secret)}`);
  events = es;

  es.onopen = async () => {
    setConn(true);
    await loadChats(); // catch up on anything missed while disconnected
    if (current) await loadHistory(current);
  };

  es.onerror = async () => {
    setConn(false);
    if (es.readyState !== EventSource.CLOSED || events !== es) return; // browser will retry itself
    // The server refused the stream: find out whether we were logged out.
    try {
      await call('GET', '/api/me');
      setTimeout(() => events === es && connect(), 2000);
    } catch (e) {
      if (e.status === 401) loggedOut('You were logged out');
      else setTimeout(() => events === es && connect(), 2000);
    }
  };

  es.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));

  es.addEventListener('presence', (e) => {
    const { id, online } = JSON.parse(e.data);
    const chat = chats.get(id);
    if (chat) { chat.online = online; renderList(); }
    if (id === current) renderPeerHeader();
  });

  // Someone deleted their account: their chat moves to a new (tombstone) id.
  es.addEventListener('account-deleted', async (e) => {
    const { formerId, peer } = JSON.parse(e.data);
    const old = chats.get(formerId);
    if (!old) return; // we never chatted with them
    chats.delete(formerId);
    const wasOpen = current === formerId;
    if (wasOpen) current = peer.id;
    if (!old.last) chats.set(peer.id, { ...peer, last: null, unread: 0 });
    await loadChats();
    if (wasOpen) {
      renderPeerHeader();
      await loadHistory(peer.id);
    }
    toast(`${peer.name} deleted their account`);
  });

  es.addEventListener('profile', (e) => {
    const p = JSON.parse(e.data);
    if (p.id === me.id) {           // changed from another tab or device
      Object.assign(me, { name: p.name, avatar: p.avatar });
      saveMe();
      renderMe();
      if (!$('profile').hidden) renderProfile();
      return;
    }
    const chat = chats.get(p.id);
    if (!chat) return;
    Object.assign(chat, { name: p.name, avatar: p.avatar });
    renderList();
    if (p.id === current) renderPeerHeader();
  });
}

function setConn(ok) {
  $('conn-dot').classList.toggle('on', ok);
  $('conn-text').textContent = ok ? 'Connected' : 'Reconnecting…';
}

function onMessage(m) {
  const mine = m.from === me.id;
  const peer = m.peer.id;
  let chat = chats.get(peer);
  if (!chat) {
    chat = { id: peer, last: null, unread: 0 };
    chats.set(peer, chat);
  }
  Object.assign(chat, { name: m.peer.name, avatar: m.peer.avatar, online: m.peer.online, last: m });

  if (peer === current) {
    appendMessage(m);
    renderPeerHeader();
    if (!mine) {
      if (document.hidden) chat.unread++;
      else markRead(peer);
    }
  } else if (!mine) {
    chat.unread++;
  }
  renderList();
}

// ---------- chat list ----------
async function loadChats() {
  const list = await call('GET', '/api/chats');
  const openEmpty = current && chats.get(current)?.last === null ? chats.get(current) : null;
  chats.clear();
  for (const c of list) chats.set(c.id, c);
  if (openEmpty && !chats.has(openEmpty.id)) chats.set(openEmpty.id, openEmpty);
  renderList();
}

function renderList() {
  const ul = $('chat-list');
  ul.textContent = '';
  const sorted = [...chats.values()].sort(
    (a, b) => (b.last?.ts ?? Infinity) - (a.last?.ts ?? Infinity));

  for (const c of sorted) {
    const li = document.createElement('li');
    li.className = 'chat-item' + (c.id === current ? ' active' : '') + (c.deleted ? ' gone' : '');

    const wrap = document.createElement('span');
    wrap.className = 'avatar-wrap';
    const dot = document.createElement('span');
    dot.className = 'dot' + (c.online ? ' on' : '');
    wrap.append(avatarEl(c.avatar, 'sm'), dot);

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = c.name;

    const time = document.createElement('div');
    time.className = 'time';
    time.textContent = c.last ? listTime(c.last.ts) : '';

    const preview = document.createElement('div');
    preview.className = 'preview';
    if (!c.last) preview.textContent = 'No messages yet';
    else if (c.last.system === 'account-deleted') preview.textContent = 'Deleted their account';
    else preview.textContent = (c.last.from === me.id ? 'You: ' : '') + c.last.text;

    li.append(wrap, name, time, preview);
    if (c.unread > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = c.unread;
      li.append(badge);
    }
    li.addEventListener('click', () => openChat(c.id));
    ul.append(li);
  }

  $('empty-list').hidden = chats.size > 0;
  const total = [...chats.values()].reduce((n, c) => n + c.unread, 0);
  document.title = total ? `(${total}) lanchat.` : 'lanchat.';
}

// ---------- finder ----------
$('finder').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('finder-error');
  err.hidden = true;
  const id = normId($('finder-input').value);

  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  if (id.length !== 6) return fail('IDs are 6 characters, like K7Q-2MX.');
  if (id === me.id) return fail("That's your own ID.");

  if (!chats.has(id)) {
    try {
      const user = await call('GET', `/api/user?peer=${id}`);
      chats.set(id, { ...user, last: null, unread: 0 });
    } catch (e2) {
      return fail(e2.status === 404 ? 'No user with that ID.' : 'Could not reach the server.');
    }
  }
  $('finder-input').value = '';
  openChat(id);
});

$('finder-input').addEventListener('input', () => ($('finder-error').hidden = true));

// ---------- panes ----------
function showPane(name) {
  $('placeholder').hidden = true;
  $('conversation').hidden = name !== 'chat';
  $('profile').hidden = name !== 'profile';
  $('open-profile').classList.toggle('active', name === 'profile');
  $('app').classList.add('in-pane');
}

function closePanes() {
  current = null;
  $('conversation').hidden = true;
  $('profile').hidden = true;
  $('placeholder').hidden = false;
  $('open-profile').classList.remove('active');
  $('app').classList.remove('in-pane');
  renderList();
}

document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', closePanes));

// The logo in the home screen's top-right corner goes back to the home screen (your ID card).
// The logo on the sign-up / log-in box is a plain image and does nothing.
$('home-logo').addEventListener('click', closePanes);

// ---------- conversation ----------
async function openChat(peer) {
  current = peer;
  showPane('chat');
  renderPeerHeader();
  renderList();
  $('messages').textContent = '';
  await loadHistory(peer);
  $('text').focus();
}

function renderPeerHeader() {
  const chat = chats.get(current);
  if (!chat) return;
  const gone = !!chat.deleted;
  setAvatar('peer-avatar', chat.avatar, 'md');
  $('peer-avatar').classList.toggle('gone', gone);
  $('peer-name').textContent = chat.name;
  // A deleted user's old ID may now belong to someone else, so don't show it.
  setId('peer-id', gone ? '' : chat.id);
  $('peer-dot').classList.toggle('on', !gone && !!chat.online);
  $('peer-status').textContent = gone ? 'Account deleted' : chat.online ? 'Online' : 'Offline';
  $('composer').hidden = gone;
  $('deleted-banner').hidden = !gone;
}

async function loadHistory(peer) {
  const msgs = await call('GET', `/api/history?peer=${peer}`);
  if (peer !== current) return; // user switched away while loading
  $('messages').textContent = '';
  shownIds = new Set();
  lastDay = '';
  msgs.forEach(appendMessage);
  if (chats.get(peer)?.unread) markRead(peer);
}

function appendMessage(m) {
  if (shownIds.has(m.id)) return;
  shownIds.add(m.id);
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;

  const day = dayLabel(m.ts);
  if (day !== lastDay) {
    const sep = document.createElement('div');
    sep.className = 'day';
    sep.textContent = day;
    box.append(sep);
    lastDay = day;
  }

  const div = document.createElement('div');
  if (m.system === 'account-deleted') {
    const name = chats.get(current)?.name || 'This user';
    div.className = 'notice';
    div.textContent = `${name} deleted their account. Their messages have been removed.`;
  } else if (m.deleted) {
    div.className = 'msg in blank'; // message from a deleted account: empty bubble
  } else {
    div.className = 'msg ' + (m.from === me.id ? 'out' : 'in');
    div.textContent = m.text;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = timeLabel(m.ts);
    div.append(t);
  }
  box.append(div);

  if (nearBottom || m.from === me.id) box.scrollTop = box.scrollHeight;
}

async function markRead(peer) {
  const chat = chats.get(peer);
  if (chat) chat.unread = 0;
  renderList();
  try { await call('POST', '/api/read', { peer }); } catch { /* not critical */ }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && current && chats.get(current)?.unread) markRead(current);
});

// ---------- composer ----------
const textarea = $('text');

function autosize() {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 2 + 'px';
}
textarea.addEventListener('input', autosize);
textarea.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = textarea.value.trim();
  if (!text || !current) return;
  textarea.value = '';
  autosize();
  try {
    const msg = await call('POST', '/api/send', { to: current, text });
    appendMessage(msg); // the live event may arrive first; duplicates are skipped
  } catch (err) {
    textarea.value = text;
    autosize();
    toast(err.message || 'Message not sent');
  }
});

// ---------- profile ----------
$('open-profile').addEventListener('click', () => {
  current = null;
  showPane('profile');
  renderList();
  hideIp();
  $('picture-grid').hidden = true;
  $('toggle-pictures').textContent = 'Change picture';
  renderProfile();
});

function renderProfile() {
  setAvatar('profile-avatar', me.avatar, 'xl');
  $('profile-name').value = me.name;
  setId('profile-id', me.id);
  $('profile-username').textContent = me.username || 'Not chosen yet';
  renderPictureGrid();
}

function renderPictureGrid() {
  const grid = $('picture-grid');
  grid.textContent = '';
  AVATARS.forEach((_, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pic' + (i === me.avatar ? ' selected' : '');
    b.title = `Picture ${i + 1}`;
    b.append(avatarEl(i, 'lg'));
    b.addEventListener('click', () => updateProfile({ avatar: i }, 'Picture updated'));
    grid.append(b);
  });
}

$('toggle-pictures').addEventListener('click', () => {
  const grid = $('picture-grid');
  grid.hidden = !grid.hidden;
  $('toggle-pictures').textContent = grid.hidden ? 'Change picture' : 'Done';
});

async function updateProfile(changes, okMessage) {
  try {
    const p = await call('POST', '/api/profile', changes);
    Object.assign(me, { name: p.name, avatar: p.avatar });
    saveMe();
    renderMe();
    renderProfile();
    toast(okMessage);
  } catch (e) {
    toast(e.message || 'Could not update profile');
    renderProfile();
  }
}

$('name-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('profile-name').value.trim();
  if (!name || name === me.name) return;
  updateProfile({ name }, 'Name updated');
});

$('copy-id').addEventListener('click', async () => {
  await copyText(fmtId(me.id));
  toast(`Copied ${fmtId(me.id)}`);
});

function hideIp() {
  $('profile-ip').textContent = '•••••••••••';
  $('reveal-ip').textContent = 'Reveal';
}

$('reveal-ip').addEventListener('click', async () => {
  if ($('reveal-ip').textContent === 'Hide') return hideIp();
  try {
    myIp = (await call('GET', '/api/me')).ip; // refresh in case the network changed
  } catch { /* fall back to the last known value */ }
  $('profile-ip').textContent = myIp || 'Unknown';
  $('reveal-ip').textContent = 'Hide';
});

// ---------- log out ----------
$('logout').addEventListener('click', () => {
  setAvatar('logout-avatar', me.avatar, 'lg');
  $('logout-name').textContent = me.name;
  setId('logout-id', me.id);
  $('logout-copy').textContent = 'Copy ID';
  $('logout-saved').checked = false;
  $('logout-confirm').disabled = true;
  $('logout-dialog').hidden = false;
  $('logout-copy').focus();
});

$('logout-copy').addEventListener('click', async () => {
  await copyText(fmtId(me.id));
  $('logout-copy').textContent = 'Copied';
  $('logout-saved').checked = true;
  $('logout-confirm').disabled = false;
});

$('logout-saved').addEventListener('change', (e) => {
  $('logout-confirm').disabled = !e.target.checked;
});

function closeDialogs() {
  $('logout-dialog').hidden = true;
  $('delete-dialog').hidden = true;
  $('attempt-dialog').hidden = true;
}
$('logout-cancel').addEventListener('click', closeDialogs);
$('delete-cancel').addEventListener('click', closeDialogs);
for (const id of ['logout-dialog', 'delete-dialog']) {
  $(id).addEventListener('click', (e) => { if (e.target === e.currentTarget) closeDialogs(); });
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDialogs(); });

$('logout-confirm').addEventListener('click', async () => {
  $('logout-confirm').disabled = true;
  if (events) { events.close(); events = null; }
  try { await call('POST', '/api/logout'); } catch { /* still log out locally */ }
  loggedOut('Logged out');
});

// ---------- delete account ----------
$('delete-account').addEventListener('click', () => {
  setId('delete-id', me.id);
  $('delete-understand').checked = false;
  $('delete-confirm').disabled = true;
  $('delete-confirm').textContent = 'Delete account';
  $('delete-dialog').hidden = false;
  $('delete-cancel').focus();
});

$('delete-understand').addEventListener('change', (e) => {
  $('delete-confirm').disabled = !e.target.checked;
});

$('delete-confirm').addEventListener('click', async () => {
  const btn = $('delete-confirm');
  btn.disabled = true;
  btn.textContent = 'Deleting…';
  if (events) { events.close(); events = null; } // the server is about to end our stream
  try {
    await call('POST', '/api/account/delete', { confirm: me.id });
  } catch (e) {
    connect();
    btn.disabled = false;
    btn.textContent = 'Delete account';
    toast(e.message || 'Could not delete the account');
    return;
  }
  loggedOut('Your account has been deleted', 'new');
});

start();
