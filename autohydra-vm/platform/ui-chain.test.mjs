/** The task form's "then run" picker must not drop a link to a task outside the current view. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const source = html.slice(html.indexOf('function fillChainPicker'), html.indexOf('function renderTasks'));

function picker(tasks, visibleIds, editingId) {
  let value = '';
  let ids = [''];
  // Like a real <select>: a value with no matching option reads back as ''.
  const select = {
    set innerHTML(markup) { ids = [...markup.matchAll(/value="([^"]*)"/g)].map((m) => m[1]); value = ''; },
    get value() { return value; },
    set value(next) { value = ids.includes(next) ? next : ''; },
  };
  const visible = () => tasks.filter((t) => visibleIds.includes(t.id)).map((task) => ({ task }));
  const fill = new Function('$', 'state', 'visibleTasks', 'editingTaskId', 'esc', `${source}; return fillChainPicker;`)(
    () => select, { tasks }, visible, editingId, String,
  );
  return { select, fill, ids: () => ids };
}

const tasks = [{ id: 'a', name: 'A', nextTaskId: 'b' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];

test('a chained task outside the filter is selected when its task is opened for editing', () => {
  const p = picker(tasks, ['a'], 'a');
  p.fill('b');
  assert.equal(p.select.value, 'b');
  assert.deepEqual(p.ids(), ['', 'a', 'b']);
  p.fill(p.select.value); // the re-render on the next poll
  assert.equal(p.select.value, 'b');
});

test('the stored link stays on offer after choosing something else, and clearing it is respected', () => {
  const p = picker(tasks, ['a', 'c'], 'a');
  p.fill('c');
  assert.deepEqual(p.ids(), ['', 'a', 'c', 'b']);
  p.fill('');
  assert.equal(p.select.value, '');
});

test('a new task is offered only the tasks in view, and a deleted target is not invented', () => {
  const p = picker(tasks, ['a'], '');
  p.fill('');
  assert.deepEqual(p.ids(), ['', 'a']);
  p.fill('gone');
  assert.equal(p.select.value, '');
  assert.deepEqual(p.ids(), ['', 'a']);
});
