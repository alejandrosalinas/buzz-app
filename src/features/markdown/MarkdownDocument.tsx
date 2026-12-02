import {
  createContext,
  isValidElement,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from "react";
import Markdown, {
  type Components,
  type ExtraProps,
  type UrlTransform,
} from "react-markdown";
import type {
  CodeBlockRenderer,
  ContributionReader,
} from "../conversation/contracts";
import { MessageLink } from "../conversation/MessageLink";
import { labelText } from "../messages/label-text";
import { recentResults } from "../messages/markdown-preparation";
import type { RelaySession } from "../relay/session";
import {
  CodeFence,
  flushOverflowChecks,
  observeTableOverflowBatched,
} from "./code-blocks";
import { isGfmOnlySyntax, parseGfm, remarkCachedTree } from "./parse-cache";
import type { MarkdownProfile } from "./profiles";
import styles from "./Markdown.module.css";

/** Heading roles: messages', a document's, a compact list's, or the host's. */
export type HeadingScale = "message" | "document" | "compact" | "inherit";

/** Per-render inputs the stable shared components read. */
export type MarkdownCapabilities = Readonly<{
  /** Routes links through `MessageLink`; without it links open externally. */
  openLink?: ((url: string) => boolean) | undefined;
  session?: RelaySession | undefined;
  /** Plugin code-block renderers; without them blocks stay plain. */
  codeBlocks?: ContributionReader<CodeBlockRenderer> | undefined;
  /** A copy action on code blocks. */
  copy?: boolean | undefined;
}>;

type LinkCapabilities = Readonly<{
  openLink?: ((url: string) => boolean) | undefined;
  session?: RelaySession | undefined;
}>;
type CodeCapabilities = Readonly<{
  codeBlocks?: ContributionReader<CodeBlockRenderer> | undefined;
  copy?: boolean | undefined;
}>;

const LinkCapabilitiesContext = createContext<LinkCapabilities>({});
const CodeCapabilitiesContext = createContext<CodeCapabilities>({});

const SCALES: Record<HeadingScale, string | undefined> = {
  message: styles.message,
  document: styles.documentScale,
  compact: styles.compact,
  inherit: undefined,
};

export function MarkdownTable({
  node: _node,
  ...props
}: ComponentPropsWithoutRef<"table"> & ExtraProps) {
  return <table ref={observeTableOverflowBatched} {...props} />;
}

/** Component types stay module-stable, so a re-render never remounts a
 * focused link or a plugin block; what changes per render is read here. */
export const sharedComponents: Components = {
  a: function SharedLink({ href, children }) {
    const { openLink, session } = useContext(LinkCapabilitiesContext);
    if (!href) return children;
    if (!openLink)
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    // A raw autolink shows its destination's name, as in messages.
    const label = labelText(children);
    const raw = label === href;
    return (
      <MessageLink
        url={href}
        label={raw ? undefined : label}
        registry={undefined}
        session={session}
        onOpenLink={openLink}
      >
        {raw ? undefined : children}
      </MessageLink>
    );
  },
  img: ({ alt }) =>
    alt ? <span className={styles.imageAlt}>{alt}</span> : null,
  pre: function SharedCode(props) {
    const { codeBlocks, copy } = useContext(CodeCapabilitiesContext);
    return <CodeFence {...props} copy={copy} registry={codeBlocks} />;
  },
  table: MarkdownTable,
};

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
const objectId = (value: object) => {
  let id = objectIds.get(value);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(value, id);
  }
  return id;
};

function documentElementCount(node: ReactNode): number {
  if (Array.isArray(node))
    return node.reduce<number>(
      (sum, child) => sum + documentElementCount(child),
      0,
    );
  return isValidElement<{ children?: ReactNode }>(node)
    ? 1 + documentElementCount(node.props.children)
    : 0;
}

// Rendered documents reuse their element tree across re-renders and remounts
// whenever profile, components, and urlTransform stay identical (~4 MB budget).
const parsedDocuments = recentResults<ReactElement>(
  4_000,
  (key, body) => 2 + documentElementCount(body) + Math.ceil(key.length / 500),
);

function renderDocumentBody(
  content: string,
  profile: MarkdownProfile,
  components: Components,
  transform: UrlTransform | undefined,
): ReactElement {
  let remarkPlugins: NonNullable<
    Parameters<typeof Markdown>[0]["remarkPlugins"]
  >;
  if (isGfmOnlySyntax(profile.syntax)) {
    const parsed = parseGfm(content);
    if (parsed.tooDeep)
      return (
        <pre className={styles.source}>
          <code>{content}</code>
        </pre>
      );
    remarkPlugins = [
      [remarkCachedTree, parsed.tree] as never,
      ...profile.transforms,
    ];
  } else {
    remarkPlugins = [...profile.syntax, ...profile.transforms];
  }
  return Markdown({
    remarkPlugins,
    components,
    skipHtml: profile.html === "omit",
    ...(transform ? { urlTransform: transform } : {}),
    children: content,
  });
}

const MarkdownDocumentBody = memo(function MarkdownDocumentBody({
  content,
  profile,
  urlTransform,
  components,
}: {
  content: string;
  profile: MarkdownProfile;
  urlTransform?: UrlTransform | undefined;
  components: Components;
}) {
  const transform = urlTransform ?? profile.urlTransform;
  // Per-instance urlTransform closures are memoized by their caller (so `memo`
  // above skips re-renders) and share `parseGfm`; keep `parsedDocuments` free
  // of single-instance closure keys.
  if (urlTransform !== undefined)
    return renderDocumentBody(content, profile, components, transform);
  const key = `${objectId(profile)}:${objectId(components)}\0${content}`;
  return parsedDocuments(key, () =>
    renderDocumentBody(content, profile, components, transform),
  );
});

/** A Markdown document with the shared element styles and components. The
 * screen supplies its profile, its components (module constants that spread
 * `sharedComponents`), and its trust policy. */
export function MarkdownDocument({
  content,
  profile,
  urlTransform,
  components,
  capabilities,
  scale,
  className,
}: {
  content: string;
  profile: MarkdownProfile;
  /** A URL policy bound to the current item; overrides the profile's. */
  urlTransform?: UrlTransform | undefined;
  components: Components;
  capabilities?: MarkdownCapabilities | undefined;
  scale: HeadingScale;
  /** The host's layout and spacing only. */
  className?: string | undefined;
}): ReactElement {
  useLayoutEffect(() => {
    flushOverflowChecks();
  });
  const openLink = capabilities?.openLink;
  const session = capabilities?.session;
  const codeBlocks = capabilities?.codeBlocks;
  const copy = capabilities?.copy;
  const linkCaps = useMemo<LinkCapabilities>(
    () => ({ openLink, session }),
    [openLink, session],
  );
  const codeCaps = useMemo<CodeCapabilities>(
    () => ({ codeBlocks, copy }),
    [codeBlocks, copy],
  );
  return (
    <div
      className={[styles.document, SCALES[scale], className]
        .filter(Boolean)
        .join(" ")}
    >
      <LinkCapabilitiesContext value={linkCaps}>
        <CodeCapabilitiesContext value={codeCaps}>
          <MarkdownDocumentBody
            content={content}
            profile={profile}
            urlTransform={urlTransform}
            components={components}
          />
        </CodeCapabilitiesContext>
      </LinkCapabilitiesContext>
    </div>
  );
}

/** A document too large or too deep to render, shown as its wrapped source. */
export function MarkdownSource({
  content,
  className,
}: {
  content: string;
  className?: string | undefined;
}): ReactElement {
  return (
    <div className={[styles.document, className].filter(Boolean).join(" ")}>
      <pre className={styles.source}>
        <code>{content}</code>
      </pre>
    </div>
  );
}
