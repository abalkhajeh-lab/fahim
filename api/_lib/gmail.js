// Gmail over IMAP, with a Google "app password" (no Google Cloud project needed).
// Env: GMAIL_USER (your Gmail address) + GMAIL_APP_PASSWORD (Google Account → Security → 2-Step Verification →
// App passwords). Answers in the same shape as the Gmail connector inside Claude, so the app's email code
// (inbox list, search_email, read_email, draft_email) works unchanged. Drafts are only saved, never sent.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import MailComposer from 'nodemailer/lib/mail-composer';

const USER = () => (process.env.GMAIL_USER || '').trim();
const PASS = () => (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
export const gmailConfigured = () => !!(USER() && PASS());

export class MailError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

const hex = dec => { try { return BigInt(String(dec)).toString(16); } catch (e) { return String(dec || ''); } };
const dec = h => { try { return BigInt('0x' + String(h).replace(/^0x/, '')).toString(); } catch (e) { throw new MailError('bad_id', 'bad id'); } };
const threadUrl = thr => 'https://mail.google.com/mail/u/0/#all/' + thr;

async function open(fn) {
  const client = new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true,
    auth: { user: USER(), pass: PASS() },
    logger: false, emitLogs: false, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 60000
  });
  try { await client.connect(); }
  catch (e) {
    const auth = e && (e.authenticationFailed || /auth|credentials|password/i.test(String(e.responseText || e.message)));
    throw new MailError(auth ? 'gmail_auth' : 'gmail_unreachable', auth ? 'Gmail refused GMAIL_USER / GMAIL_APP_PASSWORD' : 'Could not reach Gmail');
  }
  try {
    const boxes = await client.list();
    const all = (boxes.find(b => b.specialUse === '\\All') || {}).path || '[Gmail]/All Mail';
    const drafts = (boxes.find(b => b.specialUse === '\\Drafts') || {}).path || '[Gmail]/Drafts';
    return await fn(client, { all, drafts });
  } finally { await client.logout().catch(() => {}); }
}

const LABEL = { '\\Inbox': 'INBOX', '\\Sent': 'SENT', '\\Draft': 'DRAFT', '\\Important': 'IMPORTANT', '\\Starred': 'STARRED', '\\Spam': 'SPAM', '\\Trash': 'TRASH' };
const CATS = [['promotions', 'CATEGORY_PROMOTIONS'], ['social', 'CATEGORY_SOCIAL'], ['updates', 'CATEGORY_UPDATES'], ['forums', 'CATEGORY_FORUMS']];
const snip = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 220);

function toMessage(m, parsed, cats, withBody) {
  const env = m.envelope || {};
  const from = (env.from && env.from[0]) || {};
  const labelIds = [...(m.labels || [])].map(l => LABEL[l] || l);
  if (!(m.flags && m.flags.has('\\Seen'))) labelIds.push('UNREAD');
  if (cats && cats.get(m.uid)) labelIds.push(cats.get(m.uid));
  const thr = hex(m.threadId);
  const out = {
    id: hex(m.emailId), threadId: thr,
    subject: (parsed && parsed.subject) || env.subject || '',
    snippet: snip(parsed && (parsed.text || (parsed.html ? String(parsed.html).replace(/<[^>]+>/g, ' ') : ''))),
    internalDate: m.internalDate ? new Date(m.internalDate).getTime() : (env.date ? new Date(env.date).getTime() : 0),
    labelIds,
    sender: from.address || '',
    addressDisplayNames: from.address && from.name ? { [from.address]: from.name } : {},
    viewUrl: threadUrl(thr)
  };
  if (withBody) {
    out.plaintextBody = String((parsed && (parsed.text || (parsed.html ? String(parsed.html).replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ') : ''))) || '').slice(0, 20000);
    out.attachments = ((parsed && parsed.attachments) || []).map(a => ({ filename: a.filename || '' })).filter(a => a.filename).slice(0, 10);
  }
  return out;
}

async function fetchMessages(client, uids, { bodyBytes, withBody, cats }) {
  if (!uids.length) return [];
  const raw = [];
  for await (const m of client.fetch(uids.join(','), {
    uid: true, envelope: true, flags: true, labels: true, threadId: true, emailId: true, internalDate: true,
    source: { start: 0, maxLength: bodyBytes }
  }, { uid: true })) raw.push(m);
  const out = [];
  for (const m of raw) {
    let parsed = null;
    try { parsed = await simpleParser(m.source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true }); } catch (e) {}
    out.push(toMessage(m, parsed, cats, withBody));
  }
  return out.sort((a, b) => a.internalDate - b.internalDate);
}

async function categories(client, uids) {
  const map = new Map();
  if (!uids.length) return map;
  for (const [q, lab] of CATS) {
    const hit = await client.search({ uid: uids.join(','), gmraw: 'category:' + q }, { uid: true }).catch(() => []);
    for (const u of hit || []) map.set(u, lab);
  }
  return map;
}

function group(msgs, limit) {
  const by = new Map();
  for (const m of msgs) { if (!by.has(m.threadId)) by.set(m.threadId, []); by.get(m.threadId).push(m); }
  return [...by.entries()]
    .map(([id, ms]) => ({ id, messages: ms, messageCount: ms.length, viewUrl: threadUrl(id), snippet: ms[ms.length - 1].snippet, subject: ms[ms.length - 1].subject }))
    .sort((a, b) => b.messages[b.messages.length - 1].internalDate - a.messages[a.messages.length - 1].internalDate)
    .slice(0, limit);
}

// Gmail search syntax works as in Gmail (is:unread, from:, after:<unix seconds>, category:...).
// Newest first, pageSize messages per page; pageToken is an offset into the matches.
export function searchThreads({ query, pageSize, pageToken }) {
  const size = Math.max(1, Math.min(50, +pageSize || 20));
  const off = Math.max(0, parseInt(pageToken, 10) || 0);
  return open(async (client, box) => {
    const lock = await client.getMailboxLock(box.all, { readOnly: true });
    try {
      const all = (await client.search({ gmraw: String(query || 'in:inbox').slice(0, 500) }, { uid: true })) || [];
      all.sort((a, b) => b - a);
      const page = all.slice(off, off + size);
      const cats = await categories(client, page);
      const msgs = await fetchMessages(client, page, { bodyBytes: 16000, withBody: false, cats });
      return { threads: group(msgs, size), nextPageToken: off + size < all.length ? String(off + size) : '' };
    } finally { lock.release(); }
  });
}

export function getThread({ threadId, messageFormat }) {
  const full = String(messageFormat || '').toUpperCase() !== 'MINIMAL';
  return open(async (client, box) => {
    const lock = await client.getMailboxLock(box.all, { readOnly: true });
    try {
      const uids = ((await client.search({ threadId: dec(threadId) }, { uid: true })) || []).sort((a, b) => a - b).slice(-15);
      if (!uids.length) throw new MailError('not_found', 'thread not found');
      const cats = await categories(client, uids);
      const messages = await fetchMessages(client, uids, { bodyBytes: full ? 400000 : 16000, withBody: full, cats });
      return { id: String(threadId), messages, messageCount: messages.length, viewUrl: threadUrl(String(threadId)) };
    } finally { lock.release(); }
  });
}

// Saves a draft in Gmail's Drafts. Never sends.
export function createDraft({ to, cc, subject, body, replyToMessageId }) {
  const list = x => (Array.isArray(x) ? x : x ? [x] : []).map(s => String(s).trim()).filter(s => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)).slice(0, 20);
  const tos = list(to);
  if (!tos.length) throw new MailError('bad_recipient', 'no valid recipient');
  return open(async (client, box) => {
    let inReplyTo = '', references = '', subj = String(subject || '').slice(0, 250);
    if (replyToMessageId) {
      const lock = await client.getMailboxLock(box.all, { readOnly: true });
      try {
        const id = dec(replyToMessageId);
        let uids = (await client.search({ emailId: id }, { uid: true }).catch(() => [])) || [];
        if (!uids.length) uids = (await client.search({ threadId: id }, { uid: true }).catch(() => [])) || [];
        const last = uids.sort((a, b) => a - b).pop();
        if (last) {
          const m = await client.fetchOne(String(last), { envelope: true }, { uid: true });
          if (m && m.envelope && m.envelope.messageId) {
            inReplyTo = m.envelope.messageId; references = m.envelope.messageId;
            if (!subj) subj = 'Re: ' + (m.envelope.subject || '');
          }
        }
      } finally { lock.release(); }
    }
    const mail = new MailComposer({
      from: USER(), to: tos, cc: list(cc), subject: subj, text: String(body || '').slice(0, 20000),
      ...(inReplyTo ? { inReplyTo, references } : {})
    });
    const raw = await mail.compile().build();
    const r = await client.append(box.drafts, raw, ['\\Draft', '\\Seen']);
    return { id: r && r.uid ? String(r.uid) : '', viewUrl: 'https://mail.google.com/mail/u/0/#drafts' };
  });
}
