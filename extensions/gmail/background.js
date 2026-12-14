// Clicking the toolbar button opens the side panel. Everything else is in the panel itself.
const open = () => chrome.sidePanel?.setPanelBehavior({openPanelOnActionClick: true}).catch(() => {});
chrome.runtime.onInstalled.addListener(open);
chrome.runtime.onStartup.addListener(open);
