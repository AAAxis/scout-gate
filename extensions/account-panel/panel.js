// Shared by the Gmail, WhatsApp and Google Calendar panels; built-in-extensions.cjs
// copies it next to each one's app.js. No account or password is ever in this
// browser: the panel asks the Scout Web app on this computer, with a key that
// works for this one extension in this one window (electron/account-panels.cjs).

/** One element. Text only ever goes in as text: messages come from strangers. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const root = document.getElementById('app');
const show = (...nodes) => root.replaceChildren(...nodes.filter(Boolean));

let config = null;
const configured = async () => {
  config ||= await fetch(chrome.runtime.getURL('panel-launch.json')).then((r) => r.json()).catch(() => null);
  return config;
};

// The person's own clock. This browser's is the agent's: it follows the proxy.
const zone = () => ({timeZone: config?.timeZone || undefined});
/** "2026-12-15T15:00" on the person's clock. */
const localStamp = (date) => new Intl.DateTimeFormat('sv-SE', {...zone(), dateStyle: 'short', timeStyle: 'short'}).format(date).replace(' ', 'T');

/** Asks the app. Throws an Error with a sentence to show, and `code` when there is one. */
async function call(op, args = {}) {
  if (!await configured()) throw Object.assign(new Error('Open this agent from the Scout Web app to use this.'), {code: 'NO_KEY'});
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${config.port}/v1/accounts/from-page`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({runToken: config.token, op, args}),
    });
  } catch {
    throw new Error('The Scout Web app isn’t open on this computer. Open it, then try again.');
  }
  const out = await response.json().catch(() => ({}));
  if (response.status === 403) throw Object.assign(new Error('Close this agent’s window and open it again from the Scout Web app.'), {code: 'NO_KEY'});
  if (response.status === 429) throw new Error('Too many requests. Wait a minute and try again.');
  if (!response.ok) throw new Error(out.msg || 'That didn’t work. Try again.');
  if (out.error) throw Object.assign(new Error(out.error.message), {code: out.error.code});
  return out.data;
}

const button = (label, onclick, props = {}) => h('button', {type: 'button', onclick, ...props}, label);
const bar = (title, ...actions) => h('header', {className: 'bar'}, h('h1', {dir: 'auto'}, title), ...actions);
const refreshButton = (onclick) => button('Refresh', onclick, {className: 'quiet'});

/** What is wrong, and what to do about it. */
function problem(title, error, again) {
  const account = ['NOT_CONNECTED', 'NEEDS_RECONNECT', 'PLAN', 'NOT_ALLOWED'].includes(error.code);
  return [bar(title), h('div', {className: 'empty', role: 'alert'},
      h('p', {}, error.message),
      account && error.code !== 'NOT_ALLOWED' ? h('p', {className: 'soft'}, 'In the Scout Web app, open Extensions.') : null,
      button('Try again', again))];
}

const when = (iso) => {
  const date = new Date(iso);
  if (!iso || Number.isNaN(+date)) return '';
  return localStamp(date).slice(0, 10) === localStamp(new Date()).slice(0, 10) ?
    date.toLocaleTimeString([], {...zone(), hour: '2-digit', minute: '2-digit'}) :
    date.toLocaleDateString([], {...zone(), day: 'numeric', month: 'short'});
};

/** A box to write in, with a button. `send` gets the text; what was typed stays when it fails. */
function composer(label, send) {
  const text = h('textarea', {rows: 3, placeholder: label, 'aria-label': label, dir: 'auto'});
  const note = h('p', {className: 'note', role: 'status'});
  const go = h('button', {type: 'submit'}, 'Send');
  const form = h('form', {className: 'composer', onsubmit: async (event) => {
    event.preventDefault();
    const body = text.value.trim();
    if (!body || go.disabled) return;
    go.disabled = true;
    note.className = 'note';
    note.textContent = 'Sending…';
    try {
      await send(body);
      text.value = '';
      note.textContent = 'Sent.';
    } catch (error) {
      note.className = 'note bad';
      note.textContent = error.message;
    } finally {
      go.disabled = false;
    }
  }}, text, h('div', {className: 'row'}, note, go));
  return form;
}
