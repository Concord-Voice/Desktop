import React, { useEffect, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import remarkSpoiler from './plugins/remarkSpoiler';
import remarkEmojiShortcodes from './plugins/remarkEmojiShortcodes';
import remarkMentionTokens from './plugins/remarkMentionTokens';
import rehypeHighlightBudget from './plugins/rehypeHighlightBudget';
import rehypeInlineEmoji from './plugins/rehypeInlineEmoji';
import { sanitizeSchema } from './sanitizeSchema';
import SafeLink from './SafeLink';
import Spoiler from './Spoiler';
import MentionChip from './MentionChip';
import { loadHighlightTheme } from './highlightTheme';
import { useSettingsStore } from '@/renderer/stores/ui/settingsStore';
import type { MentionLookup } from './mentionTypes';
import './MarkdownContent.css';

/**
 * MarkdownContent — memoized core pipeline that renders a Markdown string
 * through remark (GFM + Concord custom plugins) → highlight budget → rehype-highlight
 * → inline emoji → rehype-sanitize, and then into React via react-markdown.
 *
 * Security: rehype-sanitize with our strict schema is the single XSS defense;
 * SafeLink is defense-in-depth for href protocols. No raw HTML passes through.
 *
 * Memoization: `propsEqual` ensures the entire plugin pipeline only re-runs
 * when `id`, `content`, `editedAt`, or `mentionLookup` actually change. Chat
 * transcripts re-render frequently and every avoided pipeline run is a win.
 */

/**
 * Maximum nesting depth allowed before falling back to plain-text rendering.
 * Prevents deeply nested blockquotes, lists, brackets, parentheses, or emphasis
 * markers from blowing the parser/render stack in ReactMarkdown / remark.
 */
export const MAX_MARKDOWN_NESTING_DEPTH = 32;

const EMPHASIS_MARKERS = new Set(['*', '_', '~']);
const LIST_BULLET_MARKERS = new Set(['-', '*', '+']);

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === undefined;
}

const ASCII_PUNCTUATION = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');

function isBoundary(ch: string | undefined): boolean {
  return isWhitespace(ch) || (ch !== undefined && ASCII_PUNCTUATION.has(ch));
}

function isFenceLine(line: string, start = 0): string | null {
  let i = start;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  const ch = line[i];
  if (ch !== '`' && ch !== '~') return null;
  let count = 0;
  while (i + count < line.length && line[i + count] === ch) count++;
  return count >= 3 ? ch : null;
}

function countListMarkerLength(line: string, start: number): number {
  const ch = line[start];
  if (LIST_BULLET_MARKERS.has(ch) && (line[start + 1] === ' ' || line[start + 1] === '\t')) {
    return 2;
  }
  let i = start;
  while (i < line.length && line[i] >= '0' && line[i] <= '9') i++;
  if (
    i > start &&
    (line[i] === '.' || line[i] === ')') &&
    (line[i + 1] === ' ' || line[i + 1] === '\t')
  ) {
    return i - start + 2;
  }
  return 0;
}

function computeBlockPrefixDepth(line: string): { depth: number; contentStart: number } {
  let i = 0;
  let blockquoteDepth = 0;
  let listDepth = 0;
  let leadingSpaces = 0;

  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ') {
      leadingSpaces += 1;
      i += 1;
      continue;
    }
    if (ch === '\t') {
      leadingSpaces += 4;
      i += 1;
      continue;
    }
    if (ch === '>') {
      blockquoteDepth += 1;
      leadingSpaces = 0;
      i += 1;
      continue;
    }
    const markerLen = countListMarkerLength(line, i);
    if (markerLen > 0) {
      listDepth += 1 + Math.floor(leadingSpaces / 2);
      leadingSpaces = 0;
      i += markerLen;
      continue;
    }
    break;
  }

  return { depth: blockquoteDepth + listDepth, contentStart: i };
}

function updateEmphasisDepth(
  line: string,
  index: number,
  marker: string,
  currentDepth: number,
  maxDepth: number
): { nextIndex: number; nextDepth: number; exceeded: boolean } {
  let end = index;
  while (end < line.length && line[end] === marker) end++;
  const runLength = end - index;
  if (runLength > maxDepth) {
    return { nextIndex: end, nextDepth: runLength, exceeded: true };
  }

  const prevWs = isWhitespace(index > 0 ? line[index - 1] : undefined);
  const nextWs = isWhitespace(end < line.length ? line[end] : undefined);
  const prevBoundary = isBoundary(index > 0 ? line[index - 1] : undefined);
  const nextBoundary = isBoundary(end < line.length ? line[end] : undefined);
  let nextDepth = currentDepth;
  if (!nextWs && prevBoundary && !nextBoundary) {
    nextDepth += runLength;
  } else if (!prevWs && nextBoundary) {
    nextDepth = Math.max(0, nextDepth - runLength);
  }
  return { nextIndex: end, nextDepth, exceeded: nextDepth > maxDepth };
}

function updateDelimiterDepth(
  ch: string,
  state: { bracketDepth: number; parenDepth: number }
): void {
  if (ch === '[') state.bracketDepth += 1;
  else if (ch === ']') state.bracketDepth = Math.max(0, state.bracketDepth - 1);
  else if (ch === '(') state.parenDepth += 1;
  else if (ch === ')') state.parenDepth = Math.max(0, state.parenDepth - 1);
}

function lineExceedsInlineLimit(line: string, start: number, maxDepth: number): boolean {
  const delimiters = { bracketDepth: 0, parenDepth: 0 };
  let emphasisDepth = 0;
  let i = start;

  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (EMPHASIS_MARKERS.has(ch)) {
      const updated = updateEmphasisDepth(line, i, ch, emphasisDepth, maxDepth);
      if (updated.exceeded) return true;
      emphasisDepth = updated.nextDepth;
      i = updated.nextIndex;
      continue;
    }
    updateDelimiterDepth(ch, delimiters);
    if (delimiters.bracketDepth > maxDepth || delimiters.parenDepth > maxDepth) return true;
    i += 1;
  }

  return false;
}

/**
 * O(n)-time, O(1)-auxiliary-memory pre-scan that rejects markdown whose block
 * or inline nesting depth exceeds `maxDepth`.
 */
export function exceedsMarkdownNestingLimit(
  content: string,
  maxDepth = MAX_MARKDOWN_NESTING_DEPTH
): boolean {
  let activeFence: string | null = null;
  let lineStart = 0;

  while (lineStart <= content.length) {
    const lineEnd = content.indexOf('\n', lineStart);
    const sliceEnd = lineEnd === -1 ? content.length : lineEnd;
    const line = content.slice(lineStart, sliceEnd);
    const prefix = computeBlockPrefixDepth(line);
    const fenceChar = isFenceLine(line, prefix.contentStart);

    if (activeFence !== null) {
      if (fenceChar === activeFence) activeFence = null;
    } else if (prefix.depth > maxDepth) {
      return true;
    } else if (fenceChar !== null) {
      activeFence = fenceChar;
    } else if (lineExceedsInlineLimit(line, prefix.contentStart, maxDepth)) {
      return true;
    }

    if (lineEnd === -1) break;
    lineStart = lineEnd + 1;
  }

  return false;
}

interface MarkdownErrorBoundaryProps {
  content: string;
  children: React.ReactNode;
}

interface MarkdownErrorBoundaryState {
  hasError: boolean;
}

export class MarkdownErrorBoundary extends React.Component<
  MarkdownErrorBoundaryProps,
  MarkdownErrorBoundaryState
> {
  state: MarkdownErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.warn('[MarkdownContent] Falling back to plain text after render error:', error.message);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return <p className="markdown-plain-fallback">{this.props.content}</p>;
    }
    return this.props.children;
  }
}

interface MarkdownContentProps {
  id: string;
  content: string;
  editedAt: string | null | undefined;
  mentionLookup: MentionLookup;
  currentUserId?: string;
  currentUserRoleIds?: ReadonlySet<string>;
}

// Module-scope anchor override. Defined outside the parent component so it
// isn't redeclared every render (Sonar rule: nested component definition).
interface MarkdownAProps {
  href?: string;
  title?: string;
  children?: React.ReactNode;
}
const MarkdownA: React.FC<MarkdownAProps> = ({ href, title, children }) => (
  <SafeLink href={href} title={title}>
    {children}
  </SafeLink>
);

// Factory returning the span override. The closure captures `mentionLookup`
// so MentionChip gets the right resolver; the returned component is declared
// once at module scope, not nested inside MarkdownContent.
function makeMarkdownSpan(
  mentionLookup: MentionLookup,
  currentUserId: string | undefined,
  currentUserRoleIds: ReadonlySet<string> | undefined
): React.FC<React.HTMLAttributes<HTMLSpanElement>> {
  const MarkdownSpan: React.FC<React.HTMLAttributes<HTMLSpanElement>> = ({
    className,
    children,
    ...props
  }) => {
    if (className === 'spoiler') {
      return <Spoiler>{children}</Spoiler>;
    }
    if (className === 'mention-highlight') {
      // Library asymmetry: the remark plugin emits hProperties.dataMention (camelCase)
      // and the sanitize schema allowlists 'dataMention'. BUT hast-util-to-jsx-runtime
      // reads property-information's info.attribute for data-* properties, which is
      // always kebab-case — so React receives the prop literally keyed 'data-mention'.
      // DO NOT change this to `dataMention`; the JSX input from react-markdown uses kebab.
      const token = (props as { 'data-mention'?: string })['data-mention'];
      if (token) {
        return (
          <MentionChip
            token={token}
            lookup={mentionLookup}
            currentUserId={currentUserId}
            currentUserRoleIds={currentUserRoleIds}
          />
        );
      }
    }
    return <span className={className}>{children}</span>;
  };
  MarkdownSpan.displayName = 'MarkdownSpan';
  return MarkdownSpan;
}

const MarkdownContentInner: React.FC<MarkdownContentProps> = ({
  id: _id,
  content,
  editedAt: _editedAt,
  mentionLookup,
  currentUserId,
  currentUserRoleIds,
}) => {
  const theme = useSettingsStore((s) => s.appearance.theme);

  useEffect(() => {
    const resolved: 'light' | 'dark' = theme === 'light' ? 'light' : 'dark';
    loadHighlightTheme(resolved);
  }, [theme]);

  const components = useMemo(
    () => ({
      a: MarkdownA,
      span: makeMarkdownSpan(mentionLookup, currentUserId, currentUserRoleIds),
    }),
    [mentionLookup, currentUserId, currentUserRoleIds]
  );

  const tooDeep = useMemo(() => exceedsMarkdownNestingLimit(content), [content]);

  if (tooDeep) {
    return (
      <div className="markdown-content">
        <p className="markdown-plain-fallback">{content}</p>
      </div>
    );
  }

  return (
    <div className="markdown-content">
      <MarkdownErrorBoundary key={content} content={content}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkSpoiler, remarkEmojiShortcodes, remarkMentionTokens]}
          rehypePlugins={[
            rehypeHighlightBudget,
            rehypeHighlight,
            rehypeInlineEmoji,
            [rehypeSanitize, sanitizeSchema],
          ]}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </MarkdownErrorBoundary>
    </div>
  );
};

function propsEqual(prev: MarkdownContentProps, next: MarkdownContentProps): boolean {
  return (
    prev.id === next.id &&
    prev.content === next.content &&
    prev.editedAt === next.editedAt &&
    prev.mentionLookup === next.mentionLookup &&
    prev.currentUserId === next.currentUserId &&
    prev.currentUserRoleIds === next.currentUserRoleIds
  );
}

const MarkdownContent = React.memo(MarkdownContentInner, propsEqual);
MarkdownContent.displayName = 'MarkdownContent';

export default MarkdownContent;
