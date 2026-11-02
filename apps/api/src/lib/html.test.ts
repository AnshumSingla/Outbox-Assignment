import { describe, expect, it } from 'vitest';
import { htmlToText, sanitizeBody, snippetOf } from './html';

describe('sanitizeBody', () => {
  it('removes scripts, event handlers and javascript: links', () => {
    const dirty = '<p onclick="x()">Hi<script>alert(1)</script><a href="javascript:alert(1)">link</a></p>';
    const clean = sanitizeBody(dirty);
    expect(clean).not.toMatch(/script|onclick|javascript:/i);
    expect(clean).toContain('Hi');
  });

  it('keeps the formatting the editor produces', () => {
    const html = '<p style="text-align: center; line-height: 1.5; margin-left: 24px"><strong>Hi</strong> <em>there</em></p><ul><li>one</li></ul>';
    const clean = sanitizeBody(html);
    expect(clean).toContain('text-align:center');
    expect(clean).toContain('<strong>Hi</strong>');
    expect(clean).toContain('<li>one</li>');
  });

  it('drops styles that are not allowlisted', () => {
    expect(sanitizeBody('<p style="position:fixed;color:red">x</p>')).not.toMatch(/position|color/);
  });
});

describe('text helpers', () => {
  it('converts HTML to readable plain text', () => {
    expect(htmlToText('<p>Hello&nbsp;<strong>world</strong></p><p>Bye</p>')).toBe('Hello world\nBye');
  });
  it('truncates snippets', () => {
    expect(snippetOf('a'.repeat(300), 20)).toHaveLength(20);
    expect(snippetOf('short   text')).toBe('short text');
  });
});
