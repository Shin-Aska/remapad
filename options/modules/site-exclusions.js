/** Options list for persistent whole-site exclusions. */
(function () {
  'use strict';

  const api = typeof chrome !== 'undefined' ? chrome : browser;
  const { STORAGE_KEY, MAX_RULES, normalize, rules } = RemapadSiteExclusions;
  const form = document.getElementById('site-exclusions-form');
  const input = document.getElementById('site-exclusion-input');
  const saveButton = document.getElementById('site-exclusion-save');
  const cancel = document.getElementById('site-exclusion-cancel');
  const list = document.getElementById('site-exclusions-list');
  const status = document.getElementById('site-exclusions-status');
  let editing = null;
  let busy = false;

  function read() {
    return api.storage.local.get(STORAGE_KEY).then(data => rules(data[STORAGE_KEY]));
  }

  function finishEdit() {
    editing = null;
    input.value = '';
    saveButton.textContent = 'Add';
    cancel.hidden = true;
  }

  function button(label, rule, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'btn-secondary';
    el.textContent = label;
    el.setAttribute('aria-label', label + ' exclusion ' + rule);
    el.addEventListener('click', onClick);
    return el;
  }

  function render(values) {
    list.replaceChildren();
    document.getElementById('site-exclusions-empty').hidden = values.length > 0;
    for (const rule of values) {
      const row = document.createElement('li');
      const name = document.createElement('code');
      name.textContent = rule;
      row.append(name, button('Edit', rule, () => {
        if (busy) return;
        editing = rule;
        input.value = rule;
        saveButton.textContent = 'Save rule';
        cancel.hidden = false;
        status.textContent = '';
        input.focus();
        input.select();
      }), button('Remove', rule, () => update(values => {
        if (!values.includes(rule)) return null;
        if (editing === rule) finishEdit();
        return values.filter(value => value !== rule);
      })));
      list.append(row);
    }
  }

  async function update(change, afterSave) {
    if (busy) return;
    busy = true;
    saveButton.disabled = true;
    try {
      const next = change(await read());
      if (next === null) return;
      await api.storage.local.set({ [STORAGE_KEY]: next });
      afterSave?.();
      render(next);
      status.textContent = 'Site exclusions updated.';
    } catch (error) {
      status.textContent = error.message || 'Could not save site exclusions.';
    } finally {
      busy = false;
      saveButton.disabled = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const rule = normalize(input.value);
    if (!rule) {
      status.textContent = 'Enter a hostname or an HTTP(S) whole-site pattern ending in /*.';
      input.focus();
      return;
    }
    const previous = editing;
    update(values => {
      if (previous && !values.includes(previous)) throw new Error('This rule was removed in another tab.');
      if (values.includes(rule) && rule !== previous) throw new Error('This site exclusion already exists.');
      if (!previous && values.length >= MAX_RULES) throw new Error('Remove an existing rule before adding another.');
      return previous ? values.map(value => value === previous ? rule : value) : [...values, rule];
    }, finishEdit);
  });

  cancel.addEventListener('click', () => {
    finishEdit();
    status.textContent = '';
    input.focus();
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEY]) render(rules(changes[STORAGE_KEY].newValue));
  });
  read().then(render).catch(() => { status.textContent = 'Could not load site exclusions.'; });
})();
