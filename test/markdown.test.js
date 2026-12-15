// The panel's markdown renderer must never pass HTML through.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderMarkdown } from '../public/js/markdown.js';

describe('markdown', () => {
  it('escapes HTML everywhere', () => {
    const out = renderMarkdown('<img src=x onerror=alert(1)> **<b>hi</b>** `<script>`\n\n| a | b |\n|---|---|\n| <i>x</i> | y |');
    assert.ok(!/<img|<b>|<script>|<i>/.test(out), out);
    assert.match(out, /&lt;img/);
  });

  it('renders tables, lists, bold, code and headings', () => {
    const out = renderMarkdown('### Plan\n**Due** soon and `code`\n\n- one\n- two\n\n1. first\n2. second\n\n| Day | Task |\n|---|:---:|\n| Tue | Taxes |');
    assert.match(out, /<h4 class="md-h">Plan<\/h4>/);
    assert.match(out, /<strong>Due<\/strong>/);
    assert.match(out, /<code>code<\/code>/);
    assert.match(out, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
    assert.match(out, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
    assert.match(out, /<th>Day<\/th><th>Task<\/th>.*<td>Tue<\/td><td>Taxes<\/td>/);
  });

  it('drops link targets and keeps the text', () => {
    assert.equal(renderMarkdown('see [the docs](javascript:alert(1))'), '<p>see the docs</p>');
  });

  it('leaves snake_case and multiplication alone', () => {
    assert.equal(renderMarkdown('max_session_minutes is 2*3'), '<p>max_session_minutes is 2*3</p>');
  });
});
