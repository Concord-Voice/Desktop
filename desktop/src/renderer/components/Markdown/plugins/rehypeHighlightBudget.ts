import type { Plugin } from 'unified';
import type { Root } from 'hast';
import { visit } from 'unist-util-visit';
import { PREMIUM_MESSAGE_CHARS } from '@/renderer/utils/policy/entitlementLimits';

/**
 * Limits how much code rehype-highlight processes in one document. Runs before it.
 *
 * Some highlight.js grammars take time that grows with the square of the input,
 * and highlighting blocks the UI thread. The budget is per document, not per
 * block, so splitting code into many blocks does not get around it. A block that
 * does not fit is still shown in full, without token colors.
 */
export const rehypeHighlightBudget: Plugin<[], Root> = () => {
  return (tree) => {
    let remaining = PREMIUM_MESSAGE_CHARS;
    visit(tree, 'element', (node, _index, parent) => {
      if (node.tagName !== 'code' || parent?.type !== 'element' || parent.tagName !== 'pre') return;

      const length = node.children.reduce(
        (sum, child) => sum + (child.type === 'text' ? child.value.length : 0),
        0
      );
      if (length <= remaining) {
        remaining -= length;
      } else {
        // rehype-highlight skips `no-highlight`; `hljs` keeps the theme's base colors.
        node.properties.className = ['hljs', 'no-highlight'];
      }
    });
  };
};

export default rehypeHighlightBudget;
