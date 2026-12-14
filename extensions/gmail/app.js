/* global h, show, call, button, bar, refreshButton, problem, when, composer, zone */
// The connected Gmail: conversations, one of them, and a reply.
let query = '';
let at = 0; // the newest screen asked for; an older answer arriving late is dropped

const nameOf = (from) => (from.match(/^\s*"?([^"<]+?)"?\s*</)?.[1] ?? from).trim() || '(unknown)';

const toArticle = (m) => h('article', {className: `message${m.outgoing ? ' mine' : ''}`, dir: 'auto'}, m.body || '(no text)',
    h('small', {}, `${m.outgoing ? 'You' : m.from} · ${m.date ? new Date(m.date).toLocaleString([], {...zone(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : ''}`));

async function inbox() {
  const mine = ++at;
  show(bar('Gmail'), h('p', {className: 'empty soft'}, 'Loading…'));
  try {
    const first = await call('list', {q: query});
    if (mine !== at) return;
    const list = h('ul', {className: 'list'});
    const more = h('div', {className: 'pad'});
    const add = ({threads, nextPageToken}) => {
      list.append(...threads.map((t) => h('li', {}, h('button', {type: 'button', className: 'item', onclick: () => thread(t.id)},
          h('span', {className: `top${t.unread ? ' unread' : ''}`}, h('span', {className: 'cut', dir: 'auto'}, nameOf(t.from), t.count > 1 ? ` (${t.count})` : ''), h('span', {}, when(t.date))),
          h('div', {className: `cut${t.unread ? ' unread' : ''}`, dir: 'auto'}, t.subject),
          h('div', {className: 'cut soft', dir: 'auto'}, t.snippet)))));
      more.hidden = !nextPageToken;
      more.replaceChildren(button('Load more', async (event) => {
        event.target.disabled = true;
        try {
          add(await call('list', {q: query, page: nextPageToken}));
        } catch (error) {
          event.target.disabled = false;
          event.target.textContent = `${error.message} Try again`;
        }
      }, {className: 'quiet'}));
    };
    add(first);
    const search = h('input', {type: 'search', value: query, placeholder: 'Search mail', 'aria-label': 'Search mail', dir: 'auto'});
    show(bar('Gmail', refreshButton(inbox)),
        h('form', {className: 'pad', onsubmit: (event) => {
          event.preventDefault();
          query = search.value.trim();
          void inbox();
        }}, search, h('p', {className: 'soft cut'}, first.email)),
        first.threads.length ? list : h('p', {className: 'empty soft'}, query ? 'Nothing matches.' : 'Your inbox is empty.'), more);
  } catch (error) {
    if (mine === at) show(...problem('Gmail', error, inbox));
  }
}

async function thread(id) {
  const mine = ++at;
  const back = button('Back', inbox, {className: 'quiet'});
  show(h('header', {className: 'bar'}, back), h('p', {className: 'empty soft'}, 'Loading…'));
  try {
    const {messages} = await call('thread', {id});
    if (mine !== at) return;
    const box = h('section', {className: 'thread'});
    show(h('header', {className: 'bar'}, back, h('h1', {dir: 'auto'}, messages[0]?.subject || '(no subject)')), box, composer('Write a reply', async (text) => {
      await call('reply', {id, text});
      // Sent. If the conversation can't be read again, that is not the reply failing.
      await call('thread', {id}).then((all) => box.replaceChildren(...all.messages.map(toArticle)), () => box.append(h('article', {className: 'message mine', dir: 'auto'}, text)));
    }));
    box.replaceChildren(...messages.map(toArticle));
    box.lastElementChild?.scrollIntoView({block: 'end'});
  } catch (error) {
    if (mine === at) show(h('header', {className: 'bar'}, back), ...problem('', error, () => thread(id)).slice(1));
  }
}
void inbox();
