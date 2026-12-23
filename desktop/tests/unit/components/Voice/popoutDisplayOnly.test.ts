// The call pop-out only displays the call: no audio, no frame loop of the opener, no
// cross-window instanceof, and "pop-out" wording (.claude/rules/domains/frontend.md
// § "Call pop-out"). A jsdom render cannot see most of this, so the sources are checked.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const RENDERER = resolve(__dirname, '../../../../src/renderer');

const FILES = [
  'components/Voice/PopoutHost.tsx',
  'components/Voice/PopoutFrame.tsx',
  'components/Voice/CallPopout.tsx',
  'components/Voice/StreamPopout.tsx',
  'components/Voice/PopoutScreen.tsx',
  'components/Voice/PopoutParticipantCard.tsx',
  'services/voice/popoutWindows.ts',
] as const;

const BANNED_TEXT: ReadonlyArray<readonly [string, RegExp]> = [
  ['AudioContext', /AudioContext/],
  ['createMediaStreamSource', /createMediaStreamSource/],
  ['createMediaElementSource', /createMediaElementSource/],
  ['requestAnimationFrame', /requestAnimationFrame/],
];

/** DOM classes. Each window has its own, so a child's node is not an instance of ours. */
const DOM_CLASS =
  /^(?:(?:HTML|SVG)\w*|\w*Element|\w*Event|Node|EventTarget|Document|DocumentFragment|ShadowRoot|Window|Text|Comment|CharacterData|Attr)$/;

/** The one test that is right: it reads an element of the opener's own `<head>`. */
const OPENER_INSTANCEOF: Readonly<Record<string, string>> = {
  'services/voice/popoutWindows.ts': 'source instanceof HTMLLinkElement',
};

const parse = (source: string): ts.SourceFile =>
  ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

/** Intrinsic elements only: `<audio.Icon>` is a component, not an <audio> element. */
function elements(source: string, tag: 'audio' | 'video'): JsxTag[] {
  const found: JsxTag[] = [];
  walk(parse(source), (node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText() === tag
    ) {
      found.push(node);
    }
  });
  return found;
}

/** Every `x instanceof <DOM class>`, also as `window.X` or `globalThis.X`. */
function domInstanceofs(source: string): ts.BinaryExpression[] {
  const found: ts.BinaryExpression[] = [];
  walk(parse(source), (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      DOM_CLASS.test(node.right.getText().replace(/^(?:window|globalThis)\./, ''))
    ) {
      found.push(node);
    }
  });
  return found;
}

/** `allowed` excuses one occurrence of that exact expression; a second one is reported. */
function bannedUses(source: string, allowed?: string): string[] {
  const instanceofs = domInstanceofs(source);
  const excused = instanceofs.findIndex((node) => node.getText() === allowed);
  const audio =
    elements(source, 'audio').length > 0 ||
    /createElement\(\s*['"`]audio['"`]|new Audio\(/.test(source);
  return [
    ...(audio ? ['<audio element'] : []),
    ...BANNED_TEXT.filter(([, pattern]) => pattern.test(source)).map(([name]) => name),
    ...instanceofs
      .filter((_node, index) => index !== excused)
      .map((node) => `instanceof ${node.right.getText()}`),
  ];
}

/** `muted` or `muted={true}`. A conditional or false value does not count. */
function isMuted(element: JsxTag): boolean {
  return element.attributes.properties.some((attribute) => {
    if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== 'muted') return false;
    const value = attribute.initializer;
    if (!value) return true;
    return ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.TrueKeyword;
  });
}

const unmutedVideos = (source: string): string[] =>
  elements(source, 'video')
    .filter((element) => !isMuted(element))
    .map((element) => element.getText());

/** String literals, template parts and JSX text. Comments and identifiers are not seen. */
function wordingProblems(source: string): string[] {
  const problems: string[] = [];
  walk(parse(source), (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      // Case matters for the short form: the window name "concord-pip:<id>" is not UI text.
      if (/PiP|PIP/.test(node.text) || /picture[\s-]*in[\s-]*picture/i.test(node.text)) {
        problems.push(node.text.trim());
      }
    }
    if (ts.isImportSpecifier(node) && /PictureInPicture/.test(node.getText())) {
      problems.push(node.getText());
    }
  });
  return problems;
}

const read = (file: string): string => readFileSync(resolve(RENDERER, file), 'utf-8');

describe('call pop-out sources are display only', () => {
  it('checks every pop-out component there is', () => {
    const onDisk = readdirSync(resolve(RENDERER, 'components/Voice'))
      .filter((name) => /Popout.*\.tsx?$/.test(name))
      .map((name) => `components/Voice/${name}`);

    expect(FILES).toEqual(expect.arrayContaining(onDisk));
  });

  it.each(FILES)('%s uses no audio, opener frame loop or cross-window instanceof', (file) => {
    const source = read(file);

    expect(source).toContain('export');
    expect(bannedUses(source, OPENER_INSTANCEOF[file])).toEqual([]);
  });

  it.each(Object.entries(OPENER_INSTANCEOF))(
    '%s still holds the instanceof it is excused for',
    (file, expression) => {
      expect(domInstanceofs(read(file)).map((node) => node.getText())).toContain(expression);
    }
  );

  it.each(FILES)('%s mutes every video element', (file) => {
    expect(unmutedVideos(read(file))).toEqual([]);
  });

  it.each(['components/Voice/PopoutScreen.tsx', 'components/Voice/PopoutParticipantCard.tsx'])(
    '%s has a video element for the muted check to read',
    (file) => {
      expect(elements(read(file), 'video')).toHaveLength(1);
    }
  );

  it.each(FILES)('%s says "pop-out" in its text', (file) => {
    expect(wordingProblems(read(file))).toEqual([]);
  });
});

describe('the checkers report a bad sample', () => {
  it.each([
    ['<audio element', 'const a = <audio autoPlay />;'],
    ['<audio element', "const el = document.createElement('audio');"],
    ['<audio element', 'const el = new Audio(url);'],
    ['AudioContext', 'const context = new AudioContext();'],
    ['createMediaStreamSource', 'context.createMediaStreamSource(stream);'],
    ['createMediaElementSource', 'context.createMediaElementSource(element);'],
    ['requestAnimationFrame', 'requestAnimationFrame(measure);'],
    ['instanceof HTMLElement', 'if (node instanceof HTMLElement) node.focus();'],
    ['instanceof HTMLVideoElement', 'if (node instanceof HTMLVideoElement) node.play();'],
    ['instanceof Element', 'const ok = target instanceof Element;'],
    ['instanceof SVGElement', 'const ok = target instanceof SVGElement;'],
    ['instanceof Node', 'const ok = target instanceof Node;'],
    ['instanceof KeyboardEvent', 'const ok = event instanceof KeyboardEvent;'],
    ['instanceof Document', 'const ok = node instanceof Document;'],
    ['instanceof window.HTMLElement', 'const ok = node instanceof window.HTMLElement;'],
  ])('reports %s', (name, sample) => {
    expect(bannedUses(sample)).toEqual([name]);
  });

  it('accepts instanceof against a class that is not from the DOM', () => {
    expect(bannedUses('const m = err instanceof Error ? err.message : String(err);')).toEqual([]);
  });

  it('excuses one occurrence of the allowed expression and no other', () => {
    const allowed = 'source instanceof HTMLLinkElement';
    const sample = `const a = ${allowed}; const b = ${allowed}; const c = node instanceof Element;`;

    expect(bannedUses(`const a = ${allowed};`, allowed)).toEqual([]);
    expect(bannedUses(sample, allowed)).toEqual([
      'instanceof HTMLLinkElement',
      'instanceof Element',
    ]);
  });

  it('does not take a component named audio for an <audio> element', () => {
    expect(bannedUses('const a = <audio.Icon size={12} />;')).toEqual([]);
  });

  it.each([
    'const a = <video autoPlay playsInline />;',
    'const a = <video muted={false} />;',
    'const a = <video muted={isLocal} />;',
    'const a = <video ref={(el) => el?.play()} onLoadedData={() => done()}></video>;',
  ])('reports an unmuted video in %s', (sample) => {
    expect(unmutedVideos(sample)).toHaveLength(1);
  });

  it('accepts a muted video, also after an attribute holding an arrow function', () => {
    const sample =
      'const a = <><video onLoadedData={() => done()} muted /><video muted={true} /></>;';

    expect(elements(sample, 'video')).toHaveLength(2);
    expect(unmutedVideos(sample)).toEqual([]);
  });

  it.each([
    "const a = 'Open PiP';",
    'const a = <button title="Close PiP" />;',
    'const a = <span>Picture-in-Picture</span>;',
    'const a = `Return from picture in picture`;',
    'const a = `${name} in PiP`;',
    'const a = `PiP for ${name}`;',
    "import { PictureInPicture2 } from 'lucide-react';",
  ])('reports the wording in %s', (sample) => {
    expect(wordingProblems(sample)).toHaveLength(1);
  });

  it('accepts the window name and comments', () => {
    const sample = '// PiP\nconst name = `concord-pip:${id}`;\nconst t = "Close pop-out";';

    expect(wordingProblems(sample)).toEqual([]);
  });
});
