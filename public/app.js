// lanchat. client
const $ = (id) => document.getElementById(id);
const normId = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isGroupId = (id) => /^G[A-Z0-9]{6}$/.test(id); // keep in sync with server.js
// User IDs are shown K7Q-2MX; group IDs G-K7Q-2MX.
const idParts = (id) => (isGroupId(id) ? [id[0], id.slice(1, 4), id.slice(4)] : [id.slice(0, 3), id.slice(3)]);
const fmtId = (id) => idParts(id).join('-');
const STORE_KEY = 'lanchat.me';
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/; // keep in sync with server.js
const USERNAME_RULE = 'Usernames are 3 to 20 characters: letters, numbers, _ or -.';

let me = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); // { id, secret, username, name, avatar }
// chatId -> a person { id, name, avatar, online, last, unread }
//        or a group  { id, group: true, name, memberCount, member, last, unread }
const chats = new Map();
const people = new Map(); // userId -> { id, name, avatar, deleted }: names for group messages
const typing = new Map(); // chatId -> Map<userId, timer>: who is typing there right now
let current = null;       // chatId of the open conversation
let readState = {};       // open conversation: other member's id -> when they last read it
let shownIds = new Set(); // message ids already rendered in the open conversation
let lastDay = '';
let lastSender = null;    // who sent the message above, so a group shows each name once per run
let lastTypingSent = 0;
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

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgIcon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

// Groups share one picture: two people.
function groupAvatarEl(size = 'md') {
  const el = document.createElement('span');
  el.className = `avatar ${size} group-avatar`;
  el.append(svgIcon([
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
    'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75',
  ]));
  return el;
}
const chatAvatar = (chat, size) => (chat.group ? groupAvatarEl(size) : avatarEl(chat.avatar, size));

// Shows an ID as keycaps, K7Q - 2MX (groups: G - K7Q - 2MX). The dashes are real text,
// so selecting it copies "K7Q-2MX".
function setId(slotId, id) {
  const el = $(slotId);
  if (!id) return el.replaceChildren();
  const parts = [];
  idParts(id).forEach((text, i) => {
    if (i) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '-';
      parts.push(sep);
    }
    const k = document.createElement('kbd');
    k.textContent = text;
    parts.push(k);
  });
  el.replaceChildren(...parts);
}

// ---------- people, notices and typing ----------
function rememberPerson(p) {
  if (p && p.id) people.set(p.id, { ...people.get(p.id), ...p });
}
const personName = (id) => (id === me?.id ? me.name : people.get(id)?.name || 'Someone');

// The text of a notice in a conversation (joined, left, deleted their account…).
function systemText(m, chat) {
  const who = m.from === me.id ? 'You' : personName(m.from);
  switch (m.system) {
    case 'created': return `${who} created the group`;
    case 'joined': return `${who} joined`;
    case 'left': return `${who} left`;
    case 'renamed': return `${who} renamed the group to "${m.name}"`;
    case 'account-deleted': {
      const name = chat?.group ? personName(m.from) : chat?.name || 'This user';
      return `${name} deleted their account. Their messages have been removed.`;
    }
    default: return '';
  }
}

function typingText(chatId) {
  const who = typing.get(chatId);
  if (!who || !who.size) return '';
  if (!chats.get(chatId)?.group) return 'typing…';
  const names = [...who.keys()].map(personName);
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return `${names.length} people are typing…`;
}

// Shows "typing…" for a few seconds; the sender's browser repeats it while they keep typing.
function setTyping(chatId, from, on) {
  let who = typing.get(chatId);
  if (!who) typing.set(chatId, (who = new Map()));
  const had = who.has(from);
  clearTimeout(who.get(from));
  if (on) who.set(from, setTimeout(() => setTyping(chatId, from, false), 4000));
  else who.delete(from);
  if (had === on) return; // nothing visible changed
  renderList();
  if (chatId === current) renderPeerHeader();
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
  people.clear();
  for (const who of typing.values()) for (const timer of who.values()) clearTimeout(timer);
  typing.clear();
  readState = {};
  current = null;
  $('chat-list').textContent = '';
  $('messages').textContent = '';
  $('logout-dialog').hidden = true;
  $('delete-dialog').hidden = true;
  $('newgroup-dialog').hidden = true;
  $('leave-dialog').hidden = true;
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
    if (people.has(id)) rememberPerson({ id, online });
    const chat = chats.get(id);
    if (chat) { chat.online = online; renderList(); }
    if (id === current) renderPeerHeader();
    refreshGroupInfo();
  });

  es.addEventListener('typing', (e) => {
    const { chat, from, name } = JSON.parse(e.data);
    if (name) rememberPerson({ id: from, name });
    setTyping(chat, from, true);
  });

  // Someone read a chat: update the ticks on my messages.
  es.addEventListener('read', (e) => {
    const { chat, by, ts } = JSON.parse(e.data);
    if (chat !== current || by === me.id) return;
    readState[by] = ts;
    updateTicks();
  });

  // I left a group (maybe on another device), or it was deleted.
  es.addEventListener('group-removed', (e) => {
    const { id } = JSON.parse(e.data);
    if (!chats.has(id)) return;
    chats.delete(id);
    if (current === id) closePanes();
    else renderList();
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
    if (people.has(p.id)) {
      rememberPerson(p);
      refreshGroupInfo();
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
  const key = m.peer.id; // the other person, or the group
  if (m.sender) rememberPerson(m.sender);
  const { sender, peer, ...msg } = m;
  let chat = chats.get(key);
  if (!chat) {
    chat = { id: key, last: null, unread: 0 };
    chats.set(key, chat);
  }
  Object.assign(chat, peer, { last: msg });
  const counts = !mine && !(chat.group && msg.system); // group notices aren't unread

  // A message ends that person's "typing…".
  const who = typing.get(key);
  if (who?.has(msg.from)) { clearTimeout(who.get(msg.from)); who.delete(msg.from); }

  if (key === current) {
    if (chat.group && msg.system === 'account-deleted') {
      loadHistory(key); // their earlier messages in this group are now blank
    } else {
      if (msg.system === 'joined') readState[msg.from] = msg.ts;
      if (msg.system === 'left') delete readState[msg.from];
      appendMessage(msg);
      if (msg.system) updateTicks();
    }
    renderPeerHeader();
    if (counts) {
      if (document.hidden) chat.unread++;
      else markRead(key);
    }
    if (chat.group && msg.system) refreshGroupInfo();
  } else if (counts) {
    chat.unread++;
  }
  renderList();
}

// ---------- chat list ----------
async function loadChats() {
  const list = await call('GET', '/api/chats');
  const openEmpty = current && chats.get(current)?.last === null ? chats.get(current) : null;
  chats.clear();
  for (const { lastSender, ...c } of list) {
    rememberPerson(lastSender);
    chats.set(c.id, c);
  }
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
    wrap.append(chatAvatar(c, 'sm'));
    if (!c.group) {
      const dot = document.createElement('span');
      dot.className = 'dot' + (c.online ? ' on' : '');
      wrap.append(dot);
    }

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = c.name;

    const time = document.createElement('div');
    time.className = 'time';
    time.textContent = c.last ? listTime(c.last.ts) : '';

    const preview = document.createElement('div');
    const typingNow = typingText(c.id);
    preview.className = 'preview' + (typingNow ? ' typing' : '');
    preview.textContent = typingNow || previewText(c);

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

function previewText(c) {
  const m = c.last;
  if (!m) return c.group && !c.member ? 'Not joined yet' : 'No messages yet';
  if (m.system === 'account-deleted' && !c.group) return 'Deleted their account';
  if (m.system) return systemText(m, c).replace(/\. Their messages have been removed\.$/, '');
  if (m.deleted) return `${personName(m.from)}: message removed`;
  const who = m.from === me.id ? 'You: ' : c.group ? `${personName(m.from)}: ` : '';
  return who + m.text;
}

// ---------- finder ----------
$('finder').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('finder-error');
  err.hidden = true;
  const id = normId($('finder-input').value);
  const group = isGroupId(id);

  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  if (!group && id.length !== 6) {
    return fail('User IDs are 6 characters, like K7Q-2MX. Group IDs start with G, like G-K7Q-2MX.');
  }
  if (id === me.id) return fail("That's your own ID.");

  if (!chats.has(id)) {
    try {
      const found = await call('GET', group ? `/api/group?gid=${id}` : `/api/user?peer=${id}`);
      delete found.members;
      chats.set(id, { ...found, last: null, unread: 0 });
    } catch (e2) {
      if (e2.status === 404) return fail(group ? 'No group with that ID.' : 'No user with that ID.');
      return fail('Could not reach the server.');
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
  $('group-pane').hidden = name !== 'group';
  $('open-profile').classList.toggle('active', name === 'profile');
  $('app').classList.add('in-pane');
}

function closePanes() {
  current = null;
  readState = {};
  $('conversation').hidden = true;
  $('profile').hidden = true;
  $('group-pane').hidden = true;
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
  readState = {};
  lastTypingSent = 0;
  showPane('chat');
  renderPeerHeader();
  renderList();
  $('messages').textContent = '';
  await loadHistory(peer);
  if (!$('composer').hidden) $('text').focus();
}

function renderPeerHeader() {
  const chat = chats.get(current);
  if (!chat) return;
  const gone = !!chat.deleted;
  const group = !!chat.group;
  const outside = group && !chat.member; // looking at a group before joining it
  $('conversation').classList.toggle('is-group', group);
  $('peer-avatar').replaceChildren(chatAvatar(chat, 'md'));
  $('peer-avatar').classList.toggle('gone', gone);
  $('peer-name').textContent = chat.name;
  // A deleted user's old ID may now belong to someone else, so don't show it.
  setId('peer-id', gone ? '' : chat.id);
  $('peer-dot').hidden = group;
  $('peer-dot').classList.toggle('on', !gone && !!chat.online);
  const typingNow = gone || outside ? '' : typingText(current);
  $('peer-status').classList.toggle('typing', !!typingNow);
  $('peer-status').textContent = typingNow
    || (gone ? 'Account deleted'
      : group ? `${chat.memberCount} ${chat.memberCount === 1 ? 'member' : 'members'}`
        : chat.online ? 'Online' : 'Offline');
  $('composer').hidden = gone || outside;
  $('deleted-banner').hidden = !gone;
  $('join-banner').hidden = !outside;
  $('group-info-btn').hidden = !group || outside;
}

function resetMessages() {
  $('messages').textContent = '';
  shownIds = new Set();
  lastDay = '';
  lastSender = null;
}

async function loadHistory(peer) {
  const chat = chats.get(peer);
  if (chat?.group && !chat.member) {
    resetMessages();
    readState = {};
    const note = document.createElement('div');
    note.className = 'notice';
    note.textContent = 'Join this group to see its messages.';
    $('messages').append(note);
    return;
  }
  let data;
  try {
    data = await call('GET', `/api/history?peer=${peer}`);
  } catch (e) {
    if (e.status !== 403) throw e;
    // No longer in this group (left on another device).
    chats.delete(peer);
    if (current === peer) closePanes();
    else renderList();
    return;
  }
  if (peer !== current) return; // user switched away while loading
  data.people.forEach(rememberPerson);
  readState = data.reads;
  resetMessages();
  data.messages.forEach(appendMessage);
  if (chats.get(peer)?.unread) markRead(peer);
}

function appendMessage(m) {
  if (shownIds.has(m.id)) return;
  shownIds.add(m.id);
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const chat = chats.get(current);
  const mine = m.from === me.id;

  const day = dayLabel(m.ts);
  if (day !== lastDay) {
    const sep = document.createElement('div');
    sep.className = 'day';
    sep.textContent = day;
    box.append(sep);
    lastDay = day;
    lastSender = null;
  }

  const div = document.createElement('div');
  if (m.system) {
    div.className = 'notice';
    div.textContent = systemText(m, chat);
    lastSender = null;
  } else {
    // In a group, each run of messages from someone else starts with their name.
    if (chat?.group && !mine && m.from !== lastSender) {
      const name = document.createElement('div');
      name.className = 'sender';
      name.textContent = personName(m.from);
      box.append(name);
    }
    lastSender = m.from;
    if (m.deleted) {
      div.className = 'msg in blank'; // message from a deleted account: empty bubble
    } else {
      div.className = 'msg ' + (mine ? 'out' : 'in');
      div.textContent = m.text;
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = timeLabel(m.ts);
      if (mine) {
        const tick = document.createElement('span');
        tick.className = 'tick';
        t.append(tick);
        div.dataset.ts = m.ts;
      }
      div.append(t);
    }
  }
  box.append(div);
  if (div.dataset.ts) setTick(div);

  if (nearBottom || mine) box.scrollTop = box.scrollHeight;
}

// ---------- read receipts ----------
// One tick: sent. Two ticks: seen (in a group, by everyone in it).
const TICK_SENT = ['M20 6 9 17l-5-5'];
const TICK_SEEN = ['M18 6 7 17l-5-5', 'm22 10-7.5 7.5L13 16'];

function setTick(div) {
  const ts = Number(div.dataset.ts);
  const group = !!chats.get(current)?.group;
  const others = Object.keys(readState);
  const seen = others.filter((id) => readState[id] >= ts);
  const all = others.length > 0 && seen.length === others.length;
  let label = 'Sent';
  if (all) label = group ? 'Seen by everyone' : 'Seen';
  else if (group && seen.length) label = `Seen by ${seen.map(personName).join(', ')}`;
  const tick = div.querySelector('.tick');
  tick.replaceChildren(svgIcon(all ? TICK_SEEN : TICK_SENT));
  tick.classList.toggle('seen', all);
  tick.title = label;
  tick.setAttribute('aria-label', label);
}

function updateTicks() {
  $('messages').querySelectorAll('.msg.out[data-ts]').forEach(setTick);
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
textarea.addEventListener('input', () => {
  autosize();
  notifyTyping();
});

// Tells the other side "typing…", at most every 2.5 seconds.
function notifyTyping() {
  const chat = chats.get(current);
  if (!chat || chat.deleted || (chat.group && !chat.member) || !textarea.value.trim()) return;
  if (Date.now() - lastTypingSent < 2500) return;
  lastTypingSent = Date.now();
  call('POST', '/api/typing', { to: current }).catch(() => {});
}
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
  lastTypingSent = 0;
  try {
    const msg = await call('POST', '/api/send', { to: current, text });
    appendMessage(msg); // the live event may arrive first; duplicates are skipped
  } catch (err) {
    textarea.value = text;
    autosize();
    toast(err.message || 'Message not sent');
  }
});

// ---------- groups ----------
$('new-group').addEventListener('click', () => {
  $('newgroup-name').value = '';
  $('newgroup-error').hidden = true;
  $('newgroup-dialog').hidden = false;
  $('newgroup-name').focus();
});

$('newgroup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('newgroup-error');
  err.hidden = true;
  const name = $('newgroup-name').value.trim();
  if (!name) return showError(err, 'Please give the group a name.');
  try {
    const g = await call('POST', '/api/groups', { name });
    if (!chats.has(g.id)) chats.set(g.id, { ...g, last: null, unread: 0 });
    else Object.assign(chats.get(g.id), g);
    $('newgroup-dialog').hidden = true;
    await openChat(g.id);
    toast(`Group created. Share its ID: ${fmtId(g.id)}`);
  } catch (e2) {
    showError(err, e2.status ? e2.message : 'Could not reach the server.');
  }
});

$('join-group').addEventListener('click', async () => {
  const gid = current;
  const btn = $('join-group');
  btn.disabled = true;
  try {
    const g = await call('POST', '/api/groups/join', { gid });
    const chat = chats.get(gid);
    if (chat) Object.assign(chat, g);
    if (current === gid) {
      renderPeerHeader();
      await loadHistory(gid);
      $('text').focus();
    }
    renderList();
    toast(`You joined ${g.name}`);
  } catch (e) {
    toast(e.message || 'Could not join the group');
  } finally {
    btn.disabled = false;
  }
});

$('group-info-btn').addEventListener('click', () => {
  showPane('group');
  $('group-avatar').replaceChildren(groupAvatarEl('xl'));
  $('group-name').value = chats.get(current)?.name || '';
  setId('group-id', current);
  $('group-members').textContent = '';
  refreshGroupInfo();
});

$('group-back').addEventListener('click', () => {
  showPane('chat');
  renderPeerHeader();
});

// Reloads the group info pane, if it's open.
async function refreshGroupInfo() {
  if ($('group-pane').hidden || !current) return;
  const gid = current;
  let g;
  try { g = await call('GET', `/api/group?gid=${gid}`); } catch { return; }
  if (gid !== current || $('group-pane').hidden || !g.members) return;
  g.members.forEach(rememberPerson);
  if (document.activeElement !== $('group-name')) $('group-name').value = g.name;
  $('group-members-label').textContent = `Members (${g.members.length})`;

  const mine = g.members.filter((p) => p.id === me.id);
  const others = g.members.filter((p) => p.id !== me.id).sort((a, b) => a.name.localeCompare(b.name));
  $('group-members').replaceChildren(...[...mine, ...others].map((p) => {
    const li = document.createElement('li');
    li.className = 'member';
    const name = document.createElement('span');
    name.className = 'name';
    const isMe = p.id === me.id;
    name.textContent = isMe ? me.name : p.name;
    if (isMe) {
      const you = document.createElement('span');
      you.className = 'you';
      you.textContent = ' (you)';
      name.append(you);
    }
    const state = document.createElement('span');
    state.className = 'state';
    const online = isMe || p.online;
    const dot = document.createElement('span');
    dot.className = 'dot' + (online ? ' on' : '');
    state.append(dot, online ? 'Online' : 'Offline');
    li.append(avatarEl(isMe ? me.avatar : p.avatar, 'sm'), name, state);
    return li;
  }));
}

$('group-name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const gid = current;
  const name = $('group-name').value.trim();
  const chat = chats.get(gid);
  if (!name || !chat || name === chat.name) return;
  try {
    const g = await call('POST', '/api/groups/rename', { gid, name });
    Object.assign(chat, g);
    renderList();
    $('group-name').blur();
    toast('Group renamed');
  } catch (e2) {
    toast(e2.message || 'Could not rename the group');
  }
});

$('group-copy').addEventListener('click', async () => {
  await copyText(fmtId(current));
  toast(`Copied ${fmtId(current)}`);
});

$('group-leave').addEventListener('click', () => {
  const chat = chats.get(current);
  if (!chat) return;
  $('leave-name').textContent = chat.name;
  $('leave-text').textContent = chat.memberCount <= 1
    ? "You're the only member, so the group and all its messages will be permanently deleted."
    : "You'll stop getting its messages. You can rejoin later with the group ID, and the other members will see that you left.";
  $('leave-confirm').disabled = false;
  $('leave-dialog').hidden = false;
  $('leave-cancel').focus();
});

$('leave-confirm').addEventListener('click', async () => {
  const gid = current;
  const name = chats.get(gid)?.name || 'the group';
  $('leave-confirm').disabled = true;
  try {
    await call('POST', '/api/groups/leave', { gid });
  } catch (e) {
    $('leave-confirm').disabled = false;
    toast(e.message || 'Could not leave the group');
    return;
  }
  $('leave-dialog').hidden = true;
  chats.delete(gid);
  closePanes();
  toast(`You left ${name}`);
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
  $('newgroup-dialog').hidden = true;
  $('leave-dialog').hidden = true;
}
$('logout-cancel').addEventListener('click', closeDialogs);
$('delete-cancel').addEventListener('click', closeDialogs);
$('newgroup-cancel').addEventListener('click', closeDialogs);
$('leave-cancel').addEventListener('click', closeDialogs);
for (const id of ['logout-dialog', 'delete-dialog', 'newgroup-dialog', 'leave-dialog']) {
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
