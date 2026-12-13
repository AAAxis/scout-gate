// The Scout Helper: two buttons. Import cookies reads a cookie file into this
// browser; Save cookies writes every cookie in this browser to a file that
// Import reads back.
//
// Everything else the extension does (seeding an agent's assigned cookies and
// saving changes back to its cookie set) runs in background.js with no controls.
const $ = (selector) => document.querySelector(selector);

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').className = isError ? 'error' : '';
}

// Files the launcher writes next to this page at launch. Absent when the
// browser was not launched from Scout Web, which is fine: both are cosmetic.
async function launchFile(name) {
  try {
    const response = await fetch(chrome.runtime.getURL(name));
    return response.ok ? await response.json() : {};
  } catch {
    return {};
  }
}

// One action at a time, and no failure may leave the buttons disabled.
async function run(action) {
  $('#import').disabled = $('#save').disabled = true;
  try {
    await action();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    $('#import').disabled = $('#save').disabled = false;
  }
}

// download() resolves while the save dialog is still open, so "Saved" has to wait
// for the file itself. Resolves to '' once written, or to Chrome's reason.
function downloadError(id) {
  return new Promise((resolve) => {
    const check = async () => {
      const [item] = await chrome.downloads.search({id});
      if (item?.state === 'in_progress') return;
      chrome.downloads.onChanged.removeListener(check);
      resolve(item?.state === 'complete' ? '' : item?.error || 'USER_CANCELED');
    };
    chrome.downloads.onChanged.addListener(check);
    void check();
  });
}

$('#import').addEventListener('click', () => $('#import-file').click());

$('#import-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) return;
  void run(async () => {
    setStatus('Importing…');
    const cookies = ScoutCookieFormat.parseCookieContent(await file.text());
    // Cleared so choosing the same file again still fires a change event.
    event.target.value = '';
    if (!cookies.length) throw new Error('No cookies found in that file.');
    // In the worker rather than here, so closing the panel cannot stop an
    // import half way.
    const result = await chrome.runtime.sendMessage({type: 'import-cookies', cookies});
    if (!result || result.error) throw new Error(result?.error || 'Import failed.');
    setStatus(`Imported ${result.count} of ${cookies.length} cookies.`, result.failed > 0);
  });
});

$('#save').addEventListener('click', () => run(async () => {
  setStatus('Saving…');
  const cookies = await chrome.cookies.getAll({});
  if (!cookies.length) throw new Error('There are no cookies to save.');
  const {name} = await launchFile('profile-meta.json');
  const stem = (name || '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^[-.]+|[-.]+$/g, '') || 'scout';
  const url = URL.createObjectURL(
      new Blob([ScoutCookieFormat.toCookieJson(cookies)], {type: 'application/json'}));
  try {
    const id = await chrome.downloads.download(
        {url, filename: `${stem}-cookies.json`, saveAs: true});
    const error = await downloadError(id);
    // Closing the save dialog is a choice, not a failure.
    if (error === 'USER_CANCELED') {
      setStatus('');
      return;
    }
    if (error) throw new Error(`The file could not be saved (${error}).`);
  } finally {
    URL.revokeObjectURL(url);
  }
  setStatus(`Saved ${cookies.length} cookies.`);
}));

void launchFile('scout-session.json').then(({theme}) => {
  if (theme) document.documentElement.dataset.theme = theme;
});

// The toolbar icon is a bitmap Chrome will not re-tint, so tell the worker which
// ink this browser actually needs.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const reportTheme = () => {
  chrome.runtime.sendMessage({type: 'toolbar-theme', dark: darkQuery.matches}).catch(() => {});
};
darkQuery.addEventListener('change', reportTheme);
reportTheme();
