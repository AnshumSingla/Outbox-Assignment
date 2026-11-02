import { Extension } from '@tiptap/core';

const BLOCKS = ['paragraph', 'heading'];
export const INDENT_STEP_PX = 24;
export const MAX_INDENT = 6;

/**
 * Adds `lineHeight` and `indent` to paragraphs and headings. Both are stored as inline styles so
 * they survive the round trip through the API (the server sanitiser allowlists exactly these styles).
 */
export const BlockStyle = Extension.create({
  name: 'blockStyle',
  addGlobalAttributes() {
    return [
      {
        types: BLOCKS,
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.lineHeight || null,
            renderHTML: (attrs: Record<string, unknown>) => (attrs.lineHeight ? { style: `line-height: ${attrs.lineHeight}` } : {}),
          },
          indent: {
            default: 0,
            parseHTML: (el: HTMLElement) => Math.round((parseInt(el.style.marginLeft || '0', 10) || 0) / INDENT_STEP_PX),
            renderHTML: (attrs: Record<string, unknown>) => (attrs.indent ? { style: `margin-left: ${Number(attrs.indent) * INDENT_STEP_PX}px` } : {}),
          },
        },
      },
    ];
  },
});
