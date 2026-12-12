import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';

import {
  allowReadOnlyDocChange,
  readOnlyTransactionFilter,
  smartListKeymap,
} from './editor-entry.js';

function createMockView(doc, anchor, readOnly) {
  let state = EditorState.create({
    doc,
    selection: { anchor },
    extensions: [
      EditorState.readOnly.of(readOnly),
      readOnlyTransactionFilter,
    ],
  });

  return {
    get state() {
      return state;
    },
    dispatch(spec) {
      state = state.update(spec).state;
    },
  };
}

function getKeyHandler(key) {
  const binding = smartListKeymap.find((item) => item.key === key);
  assert.ok(binding, `Missing keymap binding for ${key}`);
  return binding.run;
}

test('smartListKeymap blocks Enter, Tab, Shift-Tab, and format shortcuts in read-only mode', () => {
  const initialDoc = '- Không charge thêm phí infra';
  const view = createMockView(initialDoc, initialDoc.length, true);

  for (const key of ['Enter', 'Tab', 'Shift-Tab', 'Mod-b', 'Mod-i', 'Mod-k']) {
    const handled = getKeyHandler(key)(view);
    assert.equal(handled, false, `${key} should not run in read-only mode`);
    assert.equal(view.state.doc.toString(), initialDoc, `${key} must not modify read-only doc`);
  }
});

test('smartListKeymap still continues lists on Enter when editable', () => {
  const initialDoc = '- Không charge thêm phí infra';
  const view = createMockView(initialDoc, initialDoc.length, false);

  const handled = getKeyHandler('Enter')(view);

  assert.equal(handled, true);
  assert.equal(view.state.doc.toString(), '- Không charge thêm phí infra\n- ');
});

test('readOnlyTransactionFilter rejects unannotated doc mutations but allows setContent updates and selection', () => {
  const initialDoc = '- Mục 1\n- Mục 2';
  const view = createMockView(initialDoc, 0, true);

  view.dispatch({ changes: { from: initialDoc.length, to: initialDoc.length, insert: '\n- Mục 3' } });
  assert.equal(view.state.doc.toString(), initialDoc);

  view.dispatch({ selection: { anchor: 2, head: 7 } });
  assert.equal(view.state.selection.main.from, 2);
  assert.equal(view.state.selection.main.to, 7);

  const updatedDoc = '- Đã cập nhật từ setContent';
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: updatedDoc },
    annotations: allowReadOnlyDocChange.of(true),
  });
  assert.equal(view.state.doc.toString(), updatedDoc);
});
