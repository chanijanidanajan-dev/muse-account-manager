'use strict';

/**
 * Build a small script that runs inside the Muse page.
 * Muse's DOM can change, so this intentionally uses several generic
 * composer/send-button heuristics and reports what actually happened.
 */
function buildPromptScript(prompt, autoSend) {
  const promptJson = JSON.stringify(String(prompt || ''));
  const autoSendJson = JSON.stringify(Boolean(autoSend));
  return `(() => {
    const prompt = ${promptJson};
    const autoSend = ${autoSendJson};
    const visible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const candidates = Array.from(document.querySelectorAll(
      'textarea, [contenteditable="true"], [role="textbox"]'
    )).filter(visible);
    const score = (el) => {
      const text = [
        el.getAttribute('placeholder') || '',
        el.getAttribute('aria-label') || '',
        el.getAttribute('data-placeholder') || '',
        el.id || '',
        el.className || ''
      ].join(' ').toLowerCase();
      let value = 0;
      if (/message|ask|chat|prompt|reply|muse/.test(text)) value += 10;
      if (el.tagName === 'TEXTAREA') value += 4;
      const rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.45) value += 3;
      value += Math.min(rect.width / 200, 3);
      return value;
    };
    candidates.sort((a, b) => score(b) - score(a));
    const composer = candidates[0];
    if (!composer) {
      return { ok: false, inserted: false, sent: false, reason: 'Could not find the Muse message box. Open a chat first, then try again.' };
    }
    composer.focus();
    let inserted = false;
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      const proto = composer.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const next = composer.value ? composer.value + '\\n\\n' + prompt : prompt;
      if (setter) setter.call(composer, next); else composer.value = next;
      inserted = composer.value.includes(prompt);
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      inserted = document.execCommand('insertText', false, prompt);
      if (!inserted) {
        composer.textContent = (composer.textContent ? composer.textContent + '\\n\\n' : '') + prompt;
        inserted = composer.textContent.includes(prompt);
      }
    }
    composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    if (!inserted) {
      return { ok: false, inserted: false, sent: false, reason: 'Found the message box, but Muse did not accept the inserted text.' };
    }
    if (!autoSend) {
      return { ok: true, inserted: true, sent: false, reason: 'Prompt inserted. Review it in Muse, then send it when ready.' };
    }
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(visible);
    const sendButton = buttons.find((button) => {
      const label = [
        button.getAttribute('aria-label') || '',
        button.getAttribute('title') || '',
        button.textContent || '',
        button.getAttribute('data-testid') || ''
      ].join(' ').trim().toLowerCase();
      return /^(send|submit|send message)$/.test(label) || /send message|submit message/.test(label);
    }) || buttons.find((button) => button.type === 'submit');
    if (!sendButton || sendButton.disabled || sendButton.getAttribute('aria-disabled') === 'true') {
      return { ok: true, inserted: true, sent: false, reason: 'Prompt inserted, but no enabled Send button was found.' };
    }
    window.setTimeout(() => sendButton.click(), 250);
    return { ok: true, inserted: true, sent: true, reason: 'Prompt inserted and Send was clicked.' };
  })()`;
}

module.exports = { buildPromptScript };
