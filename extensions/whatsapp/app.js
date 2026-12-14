/* global h, show, call, button, bar, refreshButton, problem, when, composer */
// The workspace's WhatsApp: conversations, one of them, and writing. New
// messages are looked for every ten seconds while the panel is on screen.
let messages = [];
let open = null; // the number on screen
let box = null;
let listed = null;

const preview = (m) => `${m.direction === 'out' ? 'You: ' : ''}${m.media_name ? `📎 ${m.media_name}` : m.body}`;
const digits = (value) => value.replace(/\D/g, '');
const threadsOf = () => {
  const by = new Map();
  for (const m of messages) {
    const t = by.get(m.phone);
    if (!t) by.set(m.phone, {phone: m.phone, name: m.name, last: m});
    else if (!t.name) t.name = m.name;
  }
  return [...by.values()];
};

function drawList() {
  const threads = threadsOf();
  listed.replaceChildren(...(threads.length ? threads.map((t) => h('li', {}, h('button', {type: 'button', className: 'item', onclick: () => thread(t.phone)},
      h('span', {className: 'top'}, h('span', {className: 'cut', dir: 'auto'}, t.name || t.phone), h('span', {}, when(t.last.created_at))),
      h('div', {className: 'cut soft', dir: 'auto'}, preview(t.last))))) : [h('li', {className: 'empty soft'}, 'No conversations yet.')]));
}

function list() {
  open = box = null;
  const number = h('input', {type: 'tel', placeholder: '+972 54 123 4567', 'aria-label': 'New chat: number with country code'});
  listed = h('ul', {className: 'list'});
  drawList();
  show(bar('WhatsApp', refreshButton(start)), h('form', {className: 'pad', onsubmit: (event) => {
    event.preventDefault();
    const typed = digits(number.value);
    if (typed.length >= 8 && typed.length <= 15) thread(`+${typed}`);
    else number.focus();
  }}, h('div', {className: 'row'}, number, h('button', {type: 'submit', className: 'quiet'}, 'Open'))), listed);
}

function drawThread() {
  const mine = messages.filter((m) => m.phone === open).reverse();
  const count = box.childElementCount;
  box.replaceChildren(...(mine.length ? mine.map((m) => h('article', {className: `message${m.direction === 'out' ? ' mine' : ''}`, dir: 'auto'},
      m.media_name ? `📎 ${m.media_name}\n` : '', m.body, h('small', {}, `${when(m.created_at)}${m.status === 'failed' ? ' · not sent' : ''}`))) : [h('p', {className: 'soft'}, 'No messages yet.')]));
  if (box.childElementCount !== count) box.lastElementChild?.scrollIntoView({block: 'end'});
}

function thread(phone) {
  open = phone;
  listed = null;
  box = h('section', {className: 'thread'});
  const name = threadsOf().find((t) => t.phone === phone)?.name;
  show(h('header', {className: 'bar'}, button('Back', list, {className: 'quiet'}), h('h1', {dir: 'auto'}, name ? `${name} · ${phone}` : phone)), box, composer('Write a message', async (text) => {
    const {message} = await call('send', {to: phone, text});
    if (message && !messages.some((m) => m.id === message.id)) messages.unshift(message);
    if (open === phone) drawThread();
  }));
  drawThread();
}

async function start() {
  show(bar('WhatsApp'), h('p', {className: 'empty soft'}, 'Loading…'));
  try {
    const [status, got] = await Promise.all([call('status'), call('list')]);
    messages = got.messages;
    if (status.state !== 'open' && !messages.length) {
      throw Object.assign(new Error('Connect WhatsApp to see your conversations.'), {code: 'NOT_CONNECTED'});
    }
    list();
  } catch (error) {
    show(...problem('WhatsApp', error, start));
  }
}

setInterval(async () => {
  if (document.hidden || (!listed && !box)) return;
  const got = await call('list').catch(() => null); // tried again in ten seconds
  if (!got || got.messages[0]?.id === messages[0]?.id) return;
  messages = got.messages;
  if (box) drawThread();
  else if (listed) drawList();
}, 10_000);
void start();
