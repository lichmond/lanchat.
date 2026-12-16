// lanchat.: a small real-time text chat server for a local network.
// No dependencies: only Node's built-in modules (plus OpenSSL, once, to make the HTTPS certificate).
// Messages reach clients over Server-Sent Events; clients send with plain POSTs.

const http = require('http');
const https = require('https');
const net = require('net');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const KEY_FILE = path.join(__dirname, 'data.key');
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');
const MAX_TEXT = 2000;
const MAX_NAME = 32;
const AVATAR_COUNT = 30; // must match public/avatars.js
const MAX_SESSIONS = 20; // per user; oldest are dropped
const MAX_CLUE = 80;
const MAX_WRONG_PASSWORDS = 10; // the account is deleted on this many wrong passwords in a row
const MAX_GROUP_MEMBERS = 50;
const ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

// ---------- storage ----------
// deleted: tombstone id -> { name, avatar, formerId, deletedAt }
// When an account is deleted its chats move to a tombstone id (never 6 chars,
// so it can't collide with a real ID) and the real ID becomes free again.
// groups: group id -> { name, members: [user ids], createdBy, created }
// Group IDs are "G" plus 6 characters, so they never look like a 6-character user ID.
let db = { users: {}, messages: [], reads: {}, deleted: {}, groups: {} };

// data.json is encrypted with AES-256-GCM, so accounts and messages can't be read
// from the file on its own. The key is in data.key, created on first start.
// Without data.key, data.json can't be opened: back them up together.
function fatal(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function loadKey(dataIsEncrypted) {
  if (fs.existsSync(KEY_FILE)) {
    const key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
    if (key.length !== 32) fatal('data.key is damaged, so data.json cannot be opened. Restore data.key from a backup.');
    return key;
  }
  if (dataIsEncrypted) {
    fatal('data.json is encrypted, but data.key is missing, so it cannot be opened.\n' +
          'Put data.key back next to server.js, or delete data.json to start again with no accounts.');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Created data.key, the key that encrypts data.json. Keep it with data.json and never share it.');
  return key;
}

let stored = null;
try {
  stored = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch (e) {
  // Only a missing file means "first run". Anything else must not be overwritten.
  if (e.code !== 'ENOENT') fatal(`data.json could not be read (${e.message}). Fix or remove it, then start again.`);
}
const storedEncrypted = stored?.lanchat === 'encrypted';
const KEY = loadKey(storedEncrypted);

function encryptDb() {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(db), 'utf8'), cipher.final()]);
  return JSON.stringify({
    lanchat: 'encrypted', v: 1, alg: 'aes-256-gcm',
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  });
}

function decryptDb(box) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const text = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(text);
}

if (stored) {
  if (storedEncrypted) {
    try { stored = decryptDb(stored); } catch {
      fatal('data.json could not be decrypted with data.key. The key does not match this data file.');
    }
  }
  db = { ...db, ...stored };
}

// Upgrade users saved by older versions (one secret, no avatar).
for (const user of Object.values(db.users)) {
  if (!user.sessions) user.sessions = user.secretHash ? [user.secretHash] : [];
  delete user.secretHash;
  if (!Number.isInteger(user.avatar)) user.avatar = crypto.randomInt(AVATAR_COUNT);
  if (!Number.isInteger(user.wrongPasswords)) user.wrongPasswords = 0;
  if (user.username) user.usernameKey = user.username.toLowerCase();
  // Accounts made before usernames existed have no username; they are asked to
  // choose one the next time they open the app on a device where they're logged in.
  // Accounts made before passwords existed have user.password === undefined;
  // they are asked to set one the next time they open the app.
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, encryptDb());
    fs.renameSync(tmp, DATA_FILE);
  }, 250);
}

// Data saved by older versions is plain text: encrypt it straight away.
if (stored && !storedEncrypted) {
  console.log('Encrypting data.json…');
  save();
}

// ---------- helpers ----------
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function newId() {
  let id;
  do {
    id = Array.from(crypto.randomBytes(6), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('');
  } while (db.users[id]);
  return id;
}

function newGroupId() {
  let id;
  do {
    id = 'G' + Array.from(crypto.randomBytes(6), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('');
  } while (db.groups[id]);
  return id;
}

const normId = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isGroupId = (id) => /^G[A-Z0-9]{6}$/.test(id);
const inGroup = (gid, id) => !!db.groups[gid]?.members.includes(id);
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
const validAvatar = (n) => Number.isInteger(n) && n >= 0 && n < AVATAR_COUNT;
const cleanClue = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CLUE);

// ---------- usernames ----------
// Used to log in. 3-20 letters, numbers, _ or -. Unique ignoring case, and fixed once chosen.
// Kept private: other users only ever see the display name and the unique ID.
// (Keep in sync with USERNAME_RE in public/app.js.)
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
const cleanUsername = (s) => String(s || '').trim();

function findByUsername(username) {
  const key = cleanUsername(username).toLowerCase();
  if (!key) return null;
  for (const [id, user] of Object.entries(db.users)) if (user.usernameKey === key) return id;
  return null;
}

// Returns an error message for a new username, or null if it can be used.
function newUsernameError(username) {
  if (!USERNAME_RE.test(username)) return 'Usernames are 3 to 20 characters: letters, numbers, _ or -.';
  if (findByUsername(username)) return 'That username is taken. Try another one.';
  return null;
}

// ---------- passwords ----------
// Rules (keep in sync with public/password.js):
// 8-15 characters, at least 4 letters/numbers, 1 uppercase letter, 1 symbol,
// and no commas or periods.
function passwordProblems(pw) {
  const problems = [];
  if (typeof pw !== 'string') return ['Password is required'];
  if (pw.length < 8) problems.push('at least 8 characters');
  if (pw.length > 15) problems.push('no more than 15 characters');
  if ((pw.match(/[A-Za-z0-9]/g) || []).length < 4) problems.push('at least 4 letters or numbers');
  if (!/[A-Z]/.test(pw)) problems.push('at least 1 uppercase letter');
  if (!/[^A-Za-z0-9\s.,]/.test(pw)) problems.push('at least 1 symbol');
  if (/[.,]/.test(pw)) problems.push('no commas or periods');
  return problems;
}

// Passwords are never stored. We keep a salted scrypt hash, which is
// deliberately slow to compute and cannot be turned back into the password.
const scrypt = (pw, salt) => new Promise((resolve, reject) =>
  crypto.scrypt(pw, salt, 64, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt);
  return { salt: salt.toString('hex'), hash: key.toString('hex') };
}

async function checkPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const key = await scrypt(pw, Buffer.from(stored.salt, 'hex'));
  return crypto.timingSafeEqual(key, Buffer.from(stored.hash, 'hex'));
}

// Validates a new password + clue. Returns an error message, or null if fine.
function newPasswordError(password, clue) {
  const problems = passwordProblems(password);
  if (problems.length) return `Password doesn't meet these rules: ${problems.join(', ')}.`;
  if (clue && clue.toLowerCase().includes(password.toLowerCase())) {
    return "Your clue can't contain your password.";
  }
  return null;
}

function clientIp(req) {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '::1' ? '127.0.0.1' : ip;
}

// Start a new login session for a user; returns the secret the browser keeps.
function newSession(id) {
  const secret = crypto.randomBytes(24).toString('hex');
  const user = db.users[id];
  user.sessions.push(hash(secret));
  if (user.sessions.length > MAX_SESSIONS) user.sessions.shift();
  save();
  return secret;
}

// Returns { id, session } for a valid id + secret pair, else null.
function auth(id, secret) {
  id = normId(id);
  const user = db.users[id];
  if (!user || !secret) return null;
  const h = hash(secret);
  const hb = Buffer.from(h, 'hex');
  const ok = user.sessions.some((s) => crypto.timingSafeEqual(Buffer.from(s, 'hex'), hb));
  return ok ? { id, session: h } : null;
}

function publicUser(id) {
  const gone = db.deleted[id];
  if (gone) {
    return { id, name: gone.name, avatar: gone.avatar, online: false, deleted: true, formerId: gone.formerId };
  }
  const u = db.users[id];
  return { id, name: u?.name || 'Unknown', avatar: u?.avatar ?? 0, online: isOnline(id) };
}

// A group as one viewer sees it.
function publicGroup(gid, viewer) {
  const g = db.groups[gid];
  return { id: gid, group: true, name: g.name, memberCount: g.members.length, member: g.members.includes(viewer) };
}

// Sends a saved message live to everyone in its chat.
function deliver(msg) {
  if (isGroupId(msg.to)) {
    const g = db.groups[msg.to];
    if (!g) return;
    const sender = publicUser(msg.from);
    for (const member of g.members) push(member, 'message', { ...msg, peer: publicGroup(msg.to, member), sender });
  } else {
    // Each side receives the *other* person's profile alongside the message.
    push(msg.to, 'message', { ...msg, peer: publicUser(msg.from) });
    push(msg.from, 'message', { ...msg, peer: publicUser(msg.to) });
  }
}

// Notices in a group's conversation: created, joined, left, renamed.
function groupNotice(gid, from, system, extra = {}) {
  const msg = { id: crypto.randomUUID(), from, to: gid, text: '', system, ts: Date.now(), ...extra };
  db.messages.push(msg);
  save();
  deliver(msg);
  return msg;
}

// A group whose last member leaves is deleted, with all its messages.
function removeGroup(gid) {
  delete db.groups[gid];
  db.messages = db.messages.filter((m) => m.to !== gid);
  for (const reads of Object.values(db.reads)) delete reads[gid];
}

// Which chat a message belongs to, from one user's point of view (null if not theirs).
function chatKey(m, me) {
  if (isGroupId(m.to)) return inGroup(m.to, me) ? m.to : null;
  if (m.from === me) return m.to;
  if (m.to === me) return m.from;
  return null;
}

// Permanently remove an account. Its messages are blanked, its chats move to a
// tombstone id, and every chat partner gets a "deleted their account" notice.
// It also leaves every group it was in, with the same notice in each.
function deleteAccount(id) {
  const user = db.users[id];
  const tomb = `DEL${id}${Date.now().toString(36).toUpperCase()}`;
  db.deleted[tomb] = { name: user.name, avatar: user.avatar, formerId: id, deletedAt: Date.now() };

  const peers = new Set();
  for (const m of db.messages) {
    if (m.from === id) {
      m.from = tomb;
      m.text = '';
      m.deleted = true;
      if (!isGroupId(m.to)) peers.add(m.to);
    } else if (m.to === id) {
      m.to = tomb;
      peers.add(m.from);
    }
  }

  const notices = [];
  for (const peer of peers) {
    const notice = { id: crypto.randomUUID(), from: tomb, to: peer, text: '', system: 'account-deleted', ts: Date.now() };
    db.messages.push(notice);
    notices.push(notice);
    // Keep the partner's read position, now under the tombstone id.
    const reads = db.reads[peer];
    if (reads && reads[id] !== undefined) { reads[tomb] = reads[id]; delete reads[id]; }
  }

  const groupNotices = [];
  for (const [gid, g] of Object.entries(db.groups)) {
    if (!g.members.includes(id)) continue;
    g.members = g.members.filter((m) => m !== id);
    if (!g.members.length) { removeGroup(gid); continue; }
    const notice = { id: crypto.randomUUID(), from: tomb, to: gid, text: '', system: 'account-deleted', ts: Date.now() };
    db.messages.push(notice);
    groupNotices.push(notice);
  }

  delete db.reads[id];
  delete db.users[id];
  save();

  // Tell everyone online, so open chats with this user switch over immediately.
  broadcast('account-deleted', { formerId: id, peer: publicUser(tomb) }, id);
  for (const notice of groupNotices) deliver(notice);

  // End the deleted user's own live streams on every device.
  const set = clients.get(id);
  if (set) for (const c of [...set]) c.res.end();
  return notices.length;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 16 * 1024) { reject(new Error('too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); }
    });
  });
}

// Slow down guessing across many accounts: at most 20 failed logins per IP per 5 minutes.
const failedLogins = new Map(); // ip -> [timestamps]
function tooManyFailures(ip) {
  const recent = (failedLogins.get(ip) || []).filter((t) => Date.now() - t < 5 * 60 * 1000);
  failedLogins.set(ip, recent);
  return recent.length >= 20;
}

// ---------- live connections ----------
const clients = new Map(); // userId -> Set<{ res, session }>

const isOnline = (id) => (clients.get(id)?.size || 0) > 0;

function frame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function push(userId, event, payload) {
  const set = clients.get(userId);
  if (!set) return;
  const f = frame(event, payload);
  for (const c of set) c.res.write(f);
}

function broadcast(event, payload, exceptId) {
  for (const id of clients.keys()) if (id !== exceptId) push(id, event, payload);
}

// Group notices (joined, left…) don't count as unread; a direct "deleted their account" notice does.
function unreadCount(me, key) {
  const since = db.reads[me]?.[key] || 0;
  let n = 0;
  if (isGroupId(key)) {
    for (const m of db.messages) if (m.to === key && m.from !== me && !m.system && m.ts > since) n++;
  } else {
    for (const m of db.messages) if (m.from === key && m.to === me && m.ts > since) n++;
  }
  return n;
}

// ---------- API ----------
async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  // Create a new account with a username, a password, an optional clue and a random picture.
  if (route === 'POST /api/register') {
    const body = await readBody(req);
    const username = cleanUsername(body.username);
    const name = cleanName(body.name);
    const clue = cleanClue(body.clue);
    const usernameProblem = newUsernameError(username);
    if (usernameProblem) return send(res, 400, { error: usernameProblem });
    if (!name) return send(res, 400, { error: 'Name is required.' });
    const problem = newPasswordError(body.password, clue);
    if (problem) return send(res, 400, { error: problem });
    const password = await hashPassword(body.password);
    // Checked again: the username may have been taken while the password was hashing.
    if (findByUsername(username)) return send(res, 400, { error: 'That username is taken. Try another one.' });
    const id = newId();
    db.users[id] = {
      username,
      usernameKey: username.toLowerCase(),
      name,
      avatar: crypto.randomInt(AVATAR_COUNT),
      password,
      clue,
      wrongPasswords: 0,
      sessions: [],
      created: Date.now(),
    };
    const secret = newSession(id);
    return send(res, 200, { ...publicUser(id), username, hasPassword: true, secret });
  }

  // Log in with username + password. Wrong passwords are counted per account;
  // the 10th in a row deletes the account.
  if (route === 'POST /api/login') {
    const ip = clientIp(req);
    if (tooManyFailures(ip)) return send(res, 429, { error: 'Too many attempts. Wait a few minutes.' });
    const body = await readBody(req);
    const id = findByUsername(body.username);
    const user = id && db.users[id];
    if (!user) {
      failedLogins.get(ip).push(Date.now());
      return send(res, 401, { error: 'No account with that username.' });
    }
    if (!user.password) {
      return send(res, 403, {
        error: 'This account was created before passwords existed. Open the app on a device where ' +
               "you're still logged in to set a password.",
      });
    }

    const ok = await checkPassword(body.password, user.password);
    if (db.users[id] !== user) return send(res, 401, { error: 'No account with that username.' }); // deleted meanwhile

    if (ok) {
      user.wrongPasswords = 0;
      const secret = newSession(id);
      return send(res, 200, { ...publicUser(id), username: user.username, hasPassword: true, secret });
    }

    failedLogins.get(ip).push(Date.now());
    user.wrongPasswords += 1;
    const attempts = user.wrongPasswords;
    if (attempts >= MAX_WRONG_PASSWORDS) {
      deleteAccount(id);
      return send(res, 410, {
        error: `Wrong password entered ${MAX_WRONG_PASSWORDS} times. The account has been permanently deleted.`,
        deleted: true,
      });
    }
    save();
    return send(res, 401, {
      error: 'Wrong password.',
      attempts,
      remaining: MAX_WRONG_PASSWORDS - attempts,
      clue: attempts >= 3 ? user.clue || '' : undefined, // clue is revealed from the 3rd wrong try
    });
  }

  const who = auth(req.headers['x-id'] || url.searchParams.get('id'),
                   req.headers['x-secret'] || url.searchParams.get('secret'));
  if (!who) return send(res, 401, { error: 'unauthorized' });
  const me = who.id;

  switch (route) {
    case 'GET /api/me':
      return send(res, 200, {
        ...publicUser(me),
        username: db.users[me].username || null,
        hasPassword: !!db.users[me].password,
        ip: clientIp(req),
      });

    // Only for accounts made before usernames existed: choose one for the first time.
    case 'POST /api/username': {
      const user = db.users[me];
      if (user.username) return send(res, 400, { error: 'This account already has a username.' });
      const body = await readBody(req);
      const username = cleanUsername(body.username);
      const problem = newUsernameError(username);
      if (problem) return send(res, 400, { error: problem });
      Object.assign(user, { username, usernameKey: username.toLowerCase() });
      save();
      return send(res, 200, { username });
    }

    // Only for accounts made before passwords existed: set one for the first time.
    case 'POST /api/password': {
      const user = db.users[me];
      if (user.password) return send(res, 400, { error: 'This account already has a password.' });
      const body = await readBody(req);
      const clue = cleanClue(body.clue);
      const problem = newPasswordError(body.password, clue);
      if (problem) return send(res, 400, { error: problem });
      const password = await hashPassword(body.password);
      if (db.users[me] !== user) return send(res, 401, { error: 'unauthorized' });
      Object.assign(user, { password, clue, wrongPasswords: 0 });
      save();
      return send(res, 200, { ok: true });
    }

    case 'POST /api/profile': {
      const body = await readBody(req);
      const user = db.users[me];
      if (body.name !== undefined) {
        const name = cleanName(body.name);
        if (!name) return send(res, 400, { error: 'Name cannot be empty' });
        user.name = name;
      }
      if (body.avatar !== undefined) {
        if (!validAvatar(body.avatar)) return send(res, 400, { error: 'Invalid picture' });
        user.avatar = body.avatar;
      }
      save();
      const profile = publicUser(me);
      broadcast('profile', profile); // includes my other tabs/devices
      return send(res, 200, profile);
    }

    case 'POST /api/logout': {
      const user = db.users[me];
      user.sessions = user.sessions.filter((s) => s !== who.session);
      save();
      // Close live streams that belong to this session only.
      const set = clients.get(me);
      if (set) for (const c of [...set]) if (c.session === who.session) c.res.end();
      return send(res, 200, { ok: true });
    }

    case 'POST /api/account/delete': {
      const body = await readBody(req);
      // Require the ID in the body too, so a stray request can't delete an account.
      if (normId(body.confirm) !== me) return send(res, 400, { error: 'Confirmation does not match your ID' });
      deleteAccount(me);
      return send(res, 200, { ok: true });
    }

    case 'GET /api/user': {
      const id = normId(url.searchParams.get('peer'));
      if (!db.users[id]) return send(res, 404, { error: 'No user with that ID' });
      return send(res, 200, publicUser(id));
    }

    case 'GET /api/chats': {
      const last = new Map();
      for (const m of db.messages) {
        const key = chatKey(m, me);
        if (key) last.set(key, m);
      }
      const chats = [...last.entries()].map(([key, m]) => (isGroupId(key)
        ? { ...publicGroup(key, me), last: m, lastSender: publicUser(m.from), unread: unreadCount(me, key) }
        : { ...publicUser(key), last: m, unread: unreadCount(me, key) }
      )).sort((a, b) => b.last.ts - a.last.ts);
      return send(res, 200, chats);
    }

    // Messages in one chat, when each other member last read it (for read receipts),
    // and the people who appear in it.
    case 'GET /api/history': {
      const peer = normId(url.searchParams.get('peer'));
      let messages, reads;
      if (isGroupId(peer)) {
        if (!inGroup(peer, me)) return send(res, 403, { error: "You're not in this group." });
        messages = db.messages.filter((m) => m.to === peer);
        reads = {};
        for (const member of db.groups[peer].members) if (member !== me) reads[member] = db.reads[member]?.[peer] || 0;
      } else {
        messages = db.messages.filter((m) => (m.from === me && m.to === peer) || (m.from === peer && m.to === me));
        reads = { [peer]: db.reads[peer]?.[me] || 0 };
      }
      const ids = new Set([peer, ...messages.map((m) => m.from)]);
      if (isGroupId(peer)) db.groups[peer].members.forEach((m) => ids.add(m));
      ids.delete(me);
      const people = [...ids].filter((id) => !isGroupId(id)).map(publicUser);
      return send(res, 200, { messages, reads, people });
    }

    case 'POST /api/send': {
      const body = await readBody(req);
      const to = normId(body.to);
      const text = String(body.text || '').trim().slice(0, MAX_TEXT);
      if (isGroupId(to)) {
        if (!inGroup(to, me)) return send(res, 403, { error: "You're not in this group." });
      } else {
        if (!db.users[to]) return send(res, 404, { error: 'No user with that ID' });
        if (to === me) return send(res, 400, { error: 'You cannot message yourself' });
      }
      if (!text) return send(res, 400, { error: 'Empty message' });
      const msg = { id: crypto.randomUUID(), from: me, to, text, ts: Date.now() };
      db.messages.push(msg);
      save();
      deliver(msg);
      return send(res, 200, msg);
    }

    // Marks a chat read, and tells the other side (read receipts).
    case 'POST /api/read': {
      const body = await readBody(req);
      const peer = normId(body.peer);
      const ts = Date.now();
      (db.reads[me] ||= {})[peer] = ts;
      save();
      if (isGroupId(peer)) {
        if (inGroup(peer, me)) {
          for (const member of db.groups[peer].members) {
            if (member !== me) push(member, 'read', { chat: peer, by: me, ts });
          }
        }
      } else if (db.users[peer]) {
        push(peer, 'read', { chat: me, by: me, ts });
      }
      return send(res, 200, { ok: true });
    }

    // "Typing…": sent by the browser every few seconds while someone types. Not saved.
    case 'POST /api/typing': {
      const body = await readBody(req);
      const to = normId(body.to);
      if (isGroupId(to)) {
        if (inGroup(to, me)) {
          for (const member of db.groups[to].members) {
            if (member !== me) push(member, 'typing', { chat: to, from: me, name: db.users[me].name });
          }
        }
      } else if (db.users[to] && to !== me) {
        push(to, 'typing', { chat: me, from: me });
      }
      return send(res, 200, { ok: true });
    }

    // ----- groups -----
    case 'POST /api/groups': {
      const body = await readBody(req);
      const name = cleanName(body.name);
      if (!name) return send(res, 400, { error: 'Please give the group a name.' });
      const gid = newGroupId();
      db.groups[gid] = { name, members: [me], createdBy: me, created: Date.now() };
      (db.reads[me] ||= {})[gid] = Date.now();
      groupNotice(gid, me, 'created');
      return send(res, 200, publicGroup(gid, me));
    }

    // Anyone with the ID can see a group's name and size. Members also get the member list.
    case 'GET /api/group': {
      const gid = normId(url.searchParams.get('gid'));
      if (!db.groups[gid]) return send(res, 404, { error: 'No group with that ID' });
      const info = publicGroup(gid, me);
      if (info.member) info.members = db.groups[gid].members.map(publicUser);
      return send(res, 200, info);
    }

    case 'POST /api/groups/join': {
      const body = await readBody(req);
      const gid = normId(body.gid);
      const g = db.groups[gid];
      if (!g) return send(res, 404, { error: 'No group with that ID' });
      if (!g.members.includes(me)) {
        if (g.members.length >= MAX_GROUP_MEMBERS) {
          return send(res, 400, { error: `This group is full (${MAX_GROUP_MEMBERS} members).` });
        }
        g.members.push(me);
        (db.reads[me] ||= {})[gid] = Date.now();
        groupNotice(gid, me, 'joined');
      }
      return send(res, 200, publicGroup(gid, me));
    }

    case 'POST /api/groups/leave': {
      const body = await readBody(req);
      const gid = normId(body.gid);
      const g = db.groups[gid];
      if (!g || !g.members.includes(me)) return send(res, 400, { error: "You're not in this group." });
      g.members = g.members.filter((m) => m !== me);
      if (db.reads[me]) delete db.reads[me][gid];
      if (g.members.length) groupNotice(gid, me, 'left');
      else { removeGroup(gid); save(); }
      push(me, 'group-removed', { id: gid }); // my other tabs and devices
      return send(res, 200, { ok: true, deleted: !g.members.length });
    }

    case 'POST /api/groups/rename': {
      const body = await readBody(req);
      const gid = normId(body.gid);
      const g = db.groups[gid];
      if (!g || !g.members.includes(me)) return send(res, 403, { error: "You're not in this group." });
      const name = cleanName(body.name);
      if (!name) return send(res, 400, { error: 'Group name cannot be empty.' });
      if (name !== g.name) {
        g.name = name;
        groupNotice(gid, me, 'renamed', { name });
      }
      return send(res, 200, publicGroup(gid, me));
    }

    case 'GET /api/events': {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      if (!clients.has(me)) clients.set(me, new Set());
      const set = clients.get(me);
      const conn = { res, session: who.session };
      const wasOffline = set.size === 0;
      set.add(conn);
      if (wasOffline) broadcast('presence', { id: me, online: true }, me);

      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      res.on('close', () => {
        clearInterval(ping);
        set.delete(conn);
        if (set.size === 0 && clients.get(me) === set) {
          clients.delete(me);
          broadcast('presence', { id: me, online: false }, me);
        }
      });
      return;
    }
  }
  send(res, 404, { error: 'not found' });
}

// ---------- static files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---------- HTTPS certificate ----------
// A self-signed certificate is created with OpenSSL on first start (Git for
// Windows includes it) and saved in certs/. It is recreated automatically when
// this computer's network addresses change or it is close to expiring.

function lanIps() {
  const ips = [];
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
  }
  return ips;
}

function findOpenssl() {
  const candidates = [
    process.env.OPENSSL,
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    try { execFileSync(c, ['version'], { stdio: 'ignore' }); return c; } catch { /* try next */ }
  }
  return null;
}

function certCovers(certPem, ips) {
  try {
    const x = new crypto.X509Certificate(certPem);
    const san = x.subjectAltName || '';
    const daysLeft = (new Date(x.validTo) - Date.now()) / 86400000;
    return daysLeft > 30 && ips.every((ip) => san.includes(`IP Address:${ip}`));
  } catch {
    return false;
  }
}

function loadOrCreateCert() {
  const keyFile = path.join(CERT_DIR, 'key.pem');
  const certFile = path.join(CERT_DIR, 'cert.pem');
  const ips = ['127.0.0.1', ...lanIps()];

  if (fs.existsSync(keyFile) && fs.existsSync(certFile)) {
    const cert = fs.readFileSync(certFile, 'utf8');
    if (certCovers(cert, ips)) return { key: fs.readFileSync(keyFile), cert };
    console.log('Network addresses changed or certificate expiring: creating a new certificate…');
  }

  const openssl = findOpenssl();
  if (!openssl) return null;

  fs.mkdirSync(CERT_DIR, { recursive: true });
  const san = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join(',');
  execFileSync(openssl, [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', keyFile, '-out', certFile, '-days', '397', '-subj', '/CN=lanchat.',
    '-addext', `subjectAltName=${san}`,
    '-addext', 'extendedKeyUsage=serverAuth',
  ], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile, 'utf8') };
}

// ---------- server ----------
async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(res, decodeURIComponent(url.pathname));
  } catch (e) {
    if (!res.headersSent) send(res, 400, { error: e.message });
  }
}

function printAddresses(scheme, extra) {
  console.log(`\nlanchat. is running.\n`);
  console.log(`  On this computer:   ${scheme}://localhost:${PORT}`);
  for (const ip of lanIps()) console.log(`  On your network:    ${scheme}://${ip}:${PORT}`);
  console.log(`\nOpen one of these addresses on any device on the same Wi-Fi.`);
  if (extra) console.log(extra);
  console.log('');
}

let tls = null;
if (process.env.HTTPS !== 'off') {
  try { tls = loadOrCreateCert(); } catch (e) { console.error('Could not create a certificate:', e.message); }
}

if (!tls) {
  // No certificate available: run unencrypted, and say so loudly.
  http.createServer(handler).listen(PORT, '0.0.0.0', () => printAddresses('http',
    process.env.HTTPS === 'off'
      ? '\nHTTPS is turned off (HTTPS=off). Traffic, including passwords, is NOT encrypted.'
      : '\nWARNING: OpenSSL was not found, so HTTPS could not be set up. Traffic, including\n' +
        'passwords, is NOT encrypted. Install Git for Windows (it includes OpenSSL) or set\n' +
        'the OPENSSL environment variable to the path of openssl.exe, then restart.'));
} else {
  const httpsServer = https.createServer({ key: tls.key, cert: tls.cert }, handler);

  // Anyone who types http:// is sent to the https:// address on the same port.
  const redirectServer = http.createServer((req, res) => {
    const host = req.headers.host || `localhost:${PORT}`;
    res.writeHead(301, { Location: `https://${host}${req.url}` });
    res.end();
  });

  // One port serves both: TLS connections start with byte 0x16, plain HTTP doesn't.
  net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (first) => {
      socket.pause();
      socket.unshift(first);
      (first[0] === 0x16 ? httpsServer : redirectServer).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  }).listen(PORT, '0.0.0.0', () => {
    const fp = new crypto.X509Certificate(tls.cert).fingerprint256;
    printAddresses('https',
      '\nThe connection is encrypted with a self-signed certificate, so each browser shows a\n' +
      'security warning the first time. Choose "Advanced" then "Proceed" (or "Continue")\n' +
      'to open it. To be sure you are connecting to this computer, check that the\n' +
      "certificate's SHA-256 fingerprint in the browser matches:\n\n  " + fp);
  });
}
