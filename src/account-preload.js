'use strict';

const { ipcRenderer, webFrame } = require('electron');

function report(type, detail = {}) {
  ipcRenderer.send('account:page-event', {
    type,
    title: document.title || '',
    url: window.location.href,
    ...detail,
  });
}

// Forward page-created Notifications. The page runs in the main world, so
// install a tiny bridge there and listen for its postMessage in this preload.
try {
  webFrame.executeJavaScript(`(() => {
    if (window.__museDeskNotificationBridge) return;
    window.__museDeskNotificationBridge = true;
    const OriginalNotification = window.Notification;
    if (!OriginalNotification) return;
    function DeskNotification(title, options) {
      try {
        window.postMessage({
          source: 'muse-account-manager',
          type: 'notification',
          title: String(title || ''),
          body: String((options && options.body) || '')
        }, '*');
      } catch (_) {}
      return new OriginalNotification(title, options);
    }
    DeskNotification.permission = OriginalNotification.permission;
    DeskNotification.requestPermission = OriginalNotification.requestPermission.bind(OriginalNotification);
    window.Notification = DeskNotification;
  })()`, true).catch(() => {});
} catch (_) {}

window.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.source === 'muse-account-manager' && data.type === 'notification') {
    report('notification', { notificationTitle: data.title, body: data.body });
  }
});

let lastTitle = '';
let baselineReady = false;
let lastAssistantHash = '';
let pendingTimer = null;

function simpleHash(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return `${text.length}:${hash}`;
}

function assistantSnapshot() {
  const selectors = [
    '[data-message-author-role="assistant"]',
    '[data-role="assistant"]',
    '[data-author="assistant"]',
    '[aria-label*="Muse" i] article',
    'article',
  ];
  let nodes = [];
  for (const selector of selectors) {
    nodes = Array.from(document.querySelectorAll(selector));
    if (nodes.length) break;
  }
  const last = nodes[nodes.length - 1];
  const text = last ? String(last.innerText || last.textContent || '').trim() : '';
  return { count: nodes.length, text, hash: text ? simpleHash(text) : '' };
}

function checkForReply() {
  const title = document.title || '';
  if (title !== lastTitle) {
    const unread = /^\((\d+)\)/.exec(title);
    if (baselineReady && unread) {
      report('notification', {
        notificationTitle: 'New Muse activity',
        body: `${unread[1]} unread item${unread[1] === '1' ? '' : 's'}`,
      });
    }
    lastTitle = title;
  }

  const snapshot = assistantSnapshot();
  if (!baselineReady) {
    lastAssistantHash = snapshot.hash;
    return;
  }
  if (snapshot.hash && snapshot.hash !== lastAssistantHash) {
    // Wait for streaming to settle before notifying once.
    window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      const settled = assistantSnapshot();
      if (settled.hash && settled.hash !== lastAssistantHash) {
        lastAssistantHash = settled.hash;
        report('reply', {
          body: settled.text.replace(/\s+/g, ' ').slice(0, 180),
        });
      }
    }, 4000);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  lastTitle = document.title || '';
  const observer = new MutationObserver(() => checkForReply());
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  window.setTimeout(() => {
    const snapshot = assistantSnapshot();
    lastAssistantHash = snapshot.hash;
    baselineReady = true;
    checkForReply();
  }, 2500);
});
