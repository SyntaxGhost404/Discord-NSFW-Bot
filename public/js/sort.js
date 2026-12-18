import { h } from './dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { SAVED_SORTS, SORT_GROUPS, SORT_LABELS, TEXT } from './text.js';

// Saved has its own local ordering. Use the same picker and keyboard behavior.
export function openSortSheet({ current, saved = false, onPick, requestClose }) {
  const labels = saved ? SAVED_SORTS : SORT_LABELS;
  const options = saved ? [{ label: TEXT.saved, sorts: Object.keys(labels) }] : SORT_GROUPS;
  const groups = options.map((group) => h('div', { class: 'option-group', role: 'group', 'aria-label': group.label },
    h('h3', { class: 'option-label' }, group.label),
    group.sorts.map((sort) => {
      const selected = sort === current;
      const option = h('button', { class: 'option sq', type: 'button', 'aria-pressed': String(selected) },
        h('span', {}, labels[sort]),
        selected ? icon('check', 20) : null);
      option.addEventListener('click', () => onPick(sort));
      return option;
    })));
  const sheet = openSheet({ label: TEXT.sort, body: h('div', { class: 'sheet-body' }, groups), requestClose });
  requestAnimationFrame(() => {
    if (!sheet.element.inert) sheet.element.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: false });
  });
  return sheet;
}
