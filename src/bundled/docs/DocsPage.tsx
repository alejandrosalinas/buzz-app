import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { docKey, docUrl, type Doc } from "./model";
import { plainText } from "../../features/notifications/content";
import {
  ArrowsClockwiseIcon,
  CaretLeftIcon,
  Filter2Icon,
  NoteIcon,
  PlusIcon,
  XIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import {
  MenuCheckboxItem,
  MenuPopup,
  MenuRoot,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { Panel } from "../../shared/design-system/ui/Panel";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import { SurfaceButton } from "../../shared/design-system/ui/SurfaceButton";
import { DocAuthor, DocTime } from "./DocMetadata";
import styles from "./DocsPage.module.css";

// Collection entries keep their identity through search and are replaced on
// update. Weak keys let excerpts go when their document leaves the collection.
const excerpts = new WeakMap<Doc, string>();

function previewExcerpt(doc: Doc): string {
  const cached = excerpts.get(doc);
  if (cached !== undefined) return cached;
  const excerpt = plainText(doc.markdown, { limit: 320 });
  excerpts.set(doc, excerpt);
  return excerpt;
}

export type DocsPageProps = {
  community: string;
  entries: readonly Doc[];
  title(doc: Doc): string;
  author(doc: Doc): Parameters<typeof DocAuthor>[0];
  items: readonly { id: string; label: string; content: ReactNode }[];
  selected: string;
  query: string;
  trash: boolean;
  searchRef: RefObject<HTMLElement | null>;
  loaded: boolean;
  loading: boolean;
  showRefresh: boolean;
  more: boolean;
  error: string;
  search(query: string, commit?: boolean): void;
  openTrash(value: boolean): void;
  create(): void;
  refresh(): void;
  loadMore(): void;
  open(doc: Doc): void;
  browse(): void;
};

/** The workspace owns discovery, access, drafts and navigation. This page renders its documents. */
export function DocsPage({
  community,
  entries,
  title,
  author,
  items,
  selected,
  query,
  trash,
  searchRef,
  loaded,
  loading,
  showRefresh,
  more,
  error,
  search,
  openTrash,
  create,
  refresh,
  loadMore,
  open,
  browse,
}: DocsPageProps) {
  const backRef = useRef<HTMLButtonElement>(null);
  const reading = selected !== "browse";
  useEffect(() => {
    if (selected !== "browse" && !selected.startsWith("new:"))
      backRef.current?.focus();
  }, [selected]);
  const match = query.toLowerCase();
  const visible = entries
    .filter((doc) =>
      `${title(doc)}\n${doc.markdown}\n${doc.event.pubkey}`
        .toLowerCase()
        .includes(match),
    )
    .sort(
      (a, b) =>
        b.event.created_at - a.event.created_at ||
        a.event.id.localeCompare(b.event.id),
    );
  const emptyTrash =
    trash && (loaded || !loading) && !error && !entries.length && !query;
  const active = items.find((item) => item.id === selected);
  return (
    <div className={styles.page}>
      <div className={styles.collection} hidden={reading}>
        <Panel aria-label="Docs">
          <div className={styles.page}>
            <PanelHeader
              title={
                <PanelHeaderLabel title="Docs" icon={<NoteIcon size={16} />} />
              }
              actions={
                showRefresh && (
                  <IconButton
                    aria-label="Refresh docs"
                    title="Refresh docs"
                    icon={<ArrowsClockwiseIcon size={16} />}
                    aria-busy={loading}
                    disabled={loading}
                    onClick={refresh}
                  />
                )
              }
            />
            <div className={styles.body}>
              <SearchField
                variant="capsule"
                inputRef={searchRef}
                label={trash ? "Search Trash" : "Search docs"}
                placeholder={trash ? "Search in Trash" : "Search"}
                value={query}
                onValueChange={(value) => search(value)}
                onBlur={() => search(query, true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") search(query, true);
                }}
                prefix={
                  trash && (
                    <Button
                      size="xs"
                      variant="subtle"
                      aria-label="Exit Trash"
                      title="Back to all docs"
                      onClick={() => openTrash(false)}
                    >
                      <span>Trash</span>
                      <XIcon size={12} aria-hidden="true" />
                    </Button>
                  )
                }
                trailing={
                  <MenuRoot>
                    <MenuTrigger
                      render={
                        <IconButton
                          aria-label="Filter docs"
                          title="Filter docs"
                          variant={trash ? "prominent" : "ghost"}
                          icon={<Filter2Icon size={16} aria-hidden="true" />}
                        />
                      }
                    />
                    <MenuPopup align="end">
                      <MenuCheckboxItem
                        checked={trash}
                        onCheckedChange={openTrash}
                        closeOnClick
                      >
                        Show Trash
                      </MenuCheckboxItem>
                    </MenuPopup>
                  </MenuRoot>
                }
              />
              {error && (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="alert" className="m-0">
                    {error}
                  </p>
                  <Button size="sm" variant="subtle" onClick={refresh}>
                    Try again
                  </Button>
                </div>
              )}
              <LoadingRegion
                pending={loading}
                statusVisibility="screen-reader"
                label="Loading docs…"
              >
                {(showPending) =>
                  emptyTrash ? (
                    <EmptyState icon={null} title="Trash is empty" />
                  ) : (
                    <ul
                      className={styles.docGrid}
                      aria-label={trash ? "Trash" : "Docs"}
                    >
                      {!trash && !query && (
                        <li>
                          <SurfaceButton
                            className={styles.newDoc}
                            aria-label="New doc"
                            title="New doc"
                            onClick={create}
                          >
                            <PlusIcon size={20} aria-hidden="true" />
                          </SurfaceButton>
                        </li>
                      )}
                      {showPending &&
                        !entries.length &&
                        !error &&
                        ["first", "second", "third"].map((slot) => (
                          <li key={slot} aria-hidden="true">
                            <div className={styles.thumbnail} />
                            <div className={styles.loadingTitlePlaceholder} />
                          </li>
                        ))}
                      {visible.map((doc) => (
                        <DocPreview
                          key={docKey(doc)}
                          doc={doc}
                          title={title(doc)}
                          author={author(doc)}
                          href={docUrl(doc, community)}
                          onOpen={() => open(doc)}
                        />
                      ))}
                    </ul>
                  )
                }
              </LoadingRegion>
              {!loading && !error && query && !visible.length && (
                <p className={styles.noMatches} role="status">
                  {trash ? "No matching docs in Trash." : "No matching docs."}
                </p>
              )}
              {more && (
                <div>
                  <Button size="sm" loading={loading} onClick={loadMore}>
                    Load more docs
                  </Button>
                </div>
              )}
            </div>
          </div>
        </Panel>
      </div>
      <div className={styles.fullView} hidden={!reading}>
        <Panel aria-label="Doc details">
          <PanelHeader
            title={
              <PanelHeaderLabel
                title={active?.label ?? "Doc"}
                icon={<NoteIcon size={16} />}
              />
            }
            navigation={
              <IconButton
                ref={backRef}
                aria-label="Back to docs"
                title="Back to docs"
                icon={<CaretLeftIcon size={16} />}
                onClick={browse}
              />
            }
          />
          {items.map((item) => (
            <div
              key={item.id}
              className={styles.docView}
              hidden={item.id !== selected}
            >
              {item.content}
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}

function DocPreview({
  doc,
  title,
  author,
  href,
  onOpen,
}: {
  doc: Doc;
  title: string;
  author: Parameters<typeof DocAuthor>[0];
  href: string;
  onOpen(): void;
}) {
  const editedBy = `Last edited by ${author.name}`;
  const excerpt = previewExcerpt(doc);
  return (
    <li>
      <SurfaceButton
        className={styles.docPreview}
        nativeButton={false}
        role="link"
        aria-label={title}
        aria-description={editedBy}
        render={<a href={href} />}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          onOpen();
        }}
      >
        <svg
          className={styles.thumbnail}
          viewBox="0 0 240 150"
          aria-hidden="true"
        >
          <path
            className={styles.thumbnailPage}
            d="M22 149V48a18 18 0 0 1 18-18h160a18 18 0 0 1 18 18v101Z"
          />
          <foreignObject
            x="40"
            y="50"
            width="160"
            height="99"
            overflow="hidden"
          >
            <div className={`${styles.thumbnailText} text-metadata`}>
              <div className="line-clamp-2 text-caption" dir="auto">
                {title}
              </div>
              {excerpt && (
                <div
                  className={`${styles.thumbnailExcerpt} text-body`}
                  dir="auto"
                >
                  {excerpt}
                </div>
              )}
            </div>
          </foreignObject>
        </svg>
        <span
          className={`${styles.previewTitle} line-clamp-2 text-card-title`}
          dir="auto"
          title={title}
        >
          {title}
        </span>
        <span className={`${styles.previewMetadata} text-caption text-subtle`}>
          <span title={editedBy}>
            <DocAuthor {...author} avatarOnly />
          </span>
          <DocTime doc={doc.event} />
        </span>
      </SurfaceButton>
    </li>
  );
}
