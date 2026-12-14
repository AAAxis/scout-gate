/* global h, show, call, button, bar, refreshButton, problem, zone, localStamp */
// The connected Google Calendar: the next events, and adding one. Nobody is invited.
// A whole day has no time zone: it is read and written as UTC, so it can't slip to the day before.
const isWhole = (e) => e.start.length === 10;
const dayKey = (e) => isWhole(e) ? e.start : localStamp(new Date(e.start)).slice(0, 10);
const dayName = (key) => new Date(`${key}T00:00Z`).toLocaleDateString([], {timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long'});

async function calendar() {
  show(bar('Google Calendar'), h('p', {className: 'empty soft'}, 'Loading…'));
  try {
    const {events, email} = await call('list');
    const rows = [];
    let day = '';
    for (const e of events.filter((x) => x.start)) {
      if (dayKey(e) !== day) {
        day = dayKey(e);
        rows.push(h('li', {className: 'day'}, dayName(day)));
      }
      rows.push(h('li', {className: 'item'}, h('span', {className: 'top'}, h('span', {dir: 'auto'}, e.title),
          h('span', {}, isWhole(e) ? 'All day' : new Date(e.start).toLocaleTimeString([], {...zone(), hour: '2-digit', minute: '2-digit'})))));
    }
    show(bar('Google Calendar', refreshButton(calendar), button('Add', add)), h('p', {className: 'pad soft cut'}, email),
        rows.length ? h('ul', {className: 'list'}, rows) : h('p', {className: 'empty soft'}, 'Nothing coming up.'));
  } catch (error) {
    show(...problem('Google Calendar', error, calendar));
  }
}

function add() {
  const soon = localStamp(new Date(Date.now() + 3_600_000));
  const title = h('input', {required: true, maxLength: 200, dir: 'auto'});
  const day = h('input', {type: 'date', required: true, value: soon.slice(0, 10)});
  const time = h('input', {type: 'time', required: true, value: `${soon.slice(11, 13)}:00`});
  const minutes = h('input', {type: 'number', required: true, min: 5, max: 10080, step: 5, value: 30});
  const place = h('input', {maxLength: 300, dir: 'auto'});
  const note = h('p', {className: 'note', role: 'status'});
  const go = h('button', {type: 'submit'}, 'Add to calendar');
  // Google's id for the event: pressing again after a lost answer can't add it twice.
  let key = '';
  let keyFor = '';
  show(h('header', {className: 'bar'}, button('Back', calendar, {className: 'quiet'}), h('h1', {}, 'New event')),
      h('form', {className: 'pad', onsubmit: async (event) => {
        event.preventDefault();
        if (go.disabled) return;
        const plan = {
          title: title.value.trim(), start: `${day.value}T${time.value.slice(0, 5)}`, minutes: Number(minutes.value),
          place: place.value.trim(), timeZone: zone().timeZone,
        };
        if (!plan.title) return title.focus();
        if (JSON.stringify(plan) !== keyFor) {
          keyFor = JSON.stringify(plan);
          key = crypto.randomUUID().replace(/-/g, '');
        }
        go.disabled = true;
        note.className = 'note';
        note.textContent = 'Adding…';
        try {
          await call('add', {...plan, key});
          void calendar();
        } catch (error) {
          note.className = 'note bad';
          note.textContent = error.message;
          go.disabled = false;
        }
      }}, h('label', {}, 'Name', title), h('div', {className: 'row'}, h('label', {}, 'Day', day), h('label', {}, 'Time', time)),
      h('label', {}, 'Minutes', minutes), h('label', {}, 'Place (optional)', place), h('div', {className: 'row'}, note, go)));
  title.focus();
}
void calendar();
