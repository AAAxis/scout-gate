// The app's menu: Electron's standard one plus "Check for updates…", the only
// way to ask for an update by hand. Updates are otherwise found and downloaded
// quietly, and shown by the corner toast (UpdateToast in src/components/Shell.tsx).

const DOWNLOAD_PAGE = 'https://www.scoutweb.one/download';

/** In the app's own menu on a Mac, under Help elsewhere: where each system keeps it. */
function template({mac, name, onCheck}) {
  const check = {label: 'Check for updates…', click: () => void onCheck()};
  return [
    ...(mac ? [{
      label: name,
      submenu: [
        {role: 'about'}, check, {type: 'separator'},
        {role: 'services'}, {type: 'separator'},
        {role: 'hide'}, {role: 'hideOthers'}, {role: 'unhide'}, {type: 'separator'},
        {role: 'quit'},
      ],
    }] : []),
    {role: 'fileMenu'}, {role: 'editMenu'}, {role: 'viewMenu'}, {role: 'windowMenu'},
    {role: 'help', submenu: mac ? [] : [check]},
  ];
}

/**
 * What choosing it does. Always answers: the newest version already, downloading,
 * ready to install, or what went wrong.
 * @param check asks the feed, and starts the download when there is something newer
 * @param finishDownload resolves with the state once that download ends
 * @param ask shows a message and resolves with the button's index; Esc is `cancel`, or the first
 */
function updateCheck({state, check, finishDownload, install, openPage, ask}) {
  let busy = false;

  async function run() {
    // Checking again would throw away a download that is ready to install.
    let now = state();
    if (!now.downloaded) {
      now = now.status === 'downloading' ? now : await check();
      if (now.status === 'available' || now.status === 'downloading') {
        const finished = finishDownload();
        void ask({
          message: `Downloading Scout Desktop ${now.updateInfo?.version || ''}`.trim(),
          detail: 'You can keep working. Scout Desktop will tell you when it’s ready to install.',
          buttons: ['OK'],
        });
        now = await finished;
      }
    }
    if (now.downloaded) {
      const choice = await ask({
        message: `Scout Desktop ${now.updateInfo?.version || ''} is ready to install`.replace('  ', ' '),
        detail: 'Scout Desktop restarts to install it.',
        buttons: ['Restart & install', 'Later'],
        cancel: 1,
      });
      if (choice === 0) await install();
      return;
    }
    if (now.status === 'not-available') {
      await ask({
        message: 'You have the newest version',
        detail: `Scout Desktop ${now.currentVersion}`,
        buttons: ['OK'],
      });
      return;
    }
    const choice = await ask({
      message: 'Couldn’t get the update',
      detail: 'Check your connection and try again, or download Scout Desktop from the website.',
      buttons: ['OK', 'Open website'],
    });
    if (choice === 1) await openPage(DOWNLOAD_PAGE);
  }

  return async () => {
    if (busy) return;
    busy = true;
    try {
      await run();
    } finally {
      busy = false;
    }
  };
}

module.exports = {template, updateCheck};
