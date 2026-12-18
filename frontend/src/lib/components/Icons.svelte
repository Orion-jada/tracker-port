<script lang="ts">
  export type IconName =
    | "crosshair"
    | "ruler"
    | "axes"
    | "track"
    | "hand"
    | "undo"
    | "redo"
    | "save"
    | "export"
    | "open"
    | "video"
    | "folder"
    | "spark"
    | "play"
    | "pause"
    | "step-back"
    | "step-forward"
    | "skip-start"
    | "skip-end"
    | "zoom-in"
    | "zoom-out"
    | "fit"
    | "loupe"
    | "grid"
    | "vectors"
    | "layers"
    | "sun"
    | "moon"
    | "keyboard"
    | "plus"
    | "trash"
    | "close"
    | "link"
    | "check"
    | "alert"
    | "split"
    | "sliders"
    | "copy"
    | "image"
    | "chevron-down"
    | "book"
    | "chevron-left"
    | "chevron-right"
    | "list"
    | "sidebar-left"
    | "sidebar-right"
    | "tape"
    | "reset"
    | "flask"
    | "pointer"
    | "chart"
    | "more"
    | "expand"
    | "box-zoom"
    | "range"
    | "pin"
    | "lock"
    | "unlock"
    | "magnet"
    | "arrow-left"
    | "arrow-right"
    | "jump";

  interface Props {
    name: IconName;
    size?: number;
  }

  let { name, size = 15 }: Props = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1.45"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === "crosshair"}
    <circle cx="8" cy="8" r="4.5" />
    <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
  {:else if name === "ruler"}
    <path d="M2 10.5L10.5 2L14 5.5L5.5 14L2 10.5Z" />
    <path d="M5.5 7l1.5 1.5M8 4.5L9.5 6" />
  {:else if name === "axes"}
    <path d="M3.5 13V2.5M3.5 13H14" />
    <path d="M1.8 4.2L3.5 2.5L5.2 4.2M12.3 11.3L14 13L12.3 14.7" />
    <circle cx="3.5" cy="13" r="1.3" fill="currentColor" stroke="none" />
  {:else if name === "track"}
    <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
    <path d="M2 5V2.8A.8.8 0 0 1 2.8 2H5M11 2h2.2a.8.8 0 0 1 .8.8V5M14 11v2.2a.8.8 0 0 1-.8.8H11M5 14H2.8a.8.8 0 0 1-.8-.8V11" />
  {:else if name === "hand"}
    <path d="M6.5 8.5V3.5a1 1 0 0 1 2 0V7M8.5 7V3a1 1 0 0 1 2 0v4.2M10.5 7.2V4.5a1 1 0 0 1 2 0v5.3a4 4 0 0 1-4 4H7.4a3.5 3.5 0 0 1-3.1-1.9L2.8 9a1 1 0 0 1 1.7-1l2 2.2" />
  {:else if name === "undo"}
    <path d="M3.5 6.5H10a3.5 3.5 0 1 1 0 7H7.5" />
    <path d="M6 4L3.5 6.5L6 9" />
  {:else if name === "redo"}
    <path d="M12.5 6.5H6a3.5 3.5 0 1 0 0 7h2.5" />
    <path d="M10 4l2.5 2.5L10 9" />
  {:else if name === "save"}
    <path d="M3 2.5h8l2.5 2.5V13a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V3.3a.8.8 0 0 1 .5-.8Z" />
    <path d="M5.5 2.5v3.2h4.5V2.5M5 13.8V9.5h6v4.3" />
  {:else if name === "export"}
    <path d="M8 2.5v7.5M5.2 5.2L8 2.5l2.8 2.7" />
    <path d="M3 10.5v2.2a.8.8 0 0 0 .8.8h8.4a.8.8 0 0 0 .8-.8v-2.2" />
  {:else if name === "open" || name === "folder"}
    <path d="M2 4.3a.8.8 0 0 1 .8-.8h3.4l1.3 1.4h5.7a.8.8 0 0 1 .8.8v6.5a.8.8 0 0 1-.8.8H2.8a.8.8 0 0 1-.8-.8V4.3Z" />
  {:else if name === "video"}
    <rect x="1.8" y="3.5" width="9.2" height="9" rx="1.2" />
    <path d="M11 6.7l3.2-2v6.6l-3.2-2" />
  {:else if name === "spark"}
    <path d="M8 2l1.4 3.8L13.5 7.2l-3.7 1.6L8 13l-1.8-4.2L2.5 7.2l4.1-1.4L8 2Z" />
  {:else if name === "play"}
    <path d="M4.5 3.2L12.5 8L4.5 12.8V3.2Z" fill="currentColor" stroke="none" />
  {:else if name === "pause"}
    <rect x="4" y="3" width="2.8" height="10" rx="0.6" fill="currentColor" stroke="none" />
    <rect x="9.2" y="3" width="2.8" height="10" rx="0.6" fill="currentColor" stroke="none" />
  {:else if name === "step-back"}
    <path d="M4 3.5v9M12 3.5L6.2 8l5.8 4.5V3.5Z" />
  {:else if name === "step-forward"}
    <path d="M12 3.5v9M4 3.5L9.8 8L4 12.5V3.5Z" />
  {:else if name === "skip-start"}
    <path d="M3.5 3.5v9M12.5 3.5L6.5 8l6 4.5" />
  {:else if name === "skip-end"}
    <path d="M12.5 3.5v9M3.5 3.5L9.5 8l-6 4.5" />
  {:else if name === "zoom-in"}
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L14 14M7 5v4M5 7h4" />
  {:else if name === "zoom-out"}
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L14 14M5 7h4" />
  {:else if name === "fit"}
    <path d="M2.5 5.5V2.5h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
  {:else if name === "loupe"}
    <circle cx="7.2" cy="7.2" r="4.7" />
    <path d="M10.7 10.7L14 14M7.2 5.2v4M5.2 7.2h4" />
  {:else if name === "grid"}
    <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1" />
    <path d="M6.1 2.2v11.6M9.9 2.2v11.6M2.2 6.1h11.6M2.2 9.9h11.6" />
  {:else if name === "vectors"}
    <path d="M3 12.5L12.5 3.5M8.5 3.5h4v4" />
    <circle cx="3" cy="12.5" r="1.4" fill="currentColor" stroke="none" />
  {:else if name === "layers"}
    <path d="M8 2.5L14 5.8L8 9.1L2 5.8L8 2.5Z" />
    <path d="M2 9.2L8 12.5L14 9.2" />
  {:else if name === "sun"}
    <circle cx="8" cy="8" r="3" />
    <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
  {:else if name === "moon"}
    <path d="M13 9.7A5.3 5.3 0 0 1 6.3 3a5.5 5.5 0 1 0 6.7 6.7Z" />
  {:else if name === "keyboard"}
    <rect x="1.8" y="3.8" width="12.4" height="8.4" rx="1.4" />
    <path d="M4.2 6.5h.8M6.8 6.5h.8M9.4 6.5h.8M11.8 6.5h.1M4.8 9.5h6.4" />
  {:else if name === "plus"}
    <path d="M8 3v10M3 8h10" />
  {:else if name === "trash"}
    <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5a.8.8 0 0 0 .8.8h4.2a.8.8 0 0 0 .8-.8l.6-8.5" />
  {:else if name === "close"}
    <path d="M4 4l8 8M12 4l-8 8" />
  {:else if name === "link"}
    <path d="M6.8 9.2l2.4-2.4M5.4 10.6a2.5 2.5 0 0 1 0-3.5l1.5-1.5a2.5 2.5 0 0 1 3.5 0M10.6 5.4a2.5 2.5 0 0 1 0 3.5l-1.5 1.5a2.5 2.5 0 0 1-3.5 0" />
  {:else if name === "check"}
    <path d="M3 8.4L6.4 11.8L13 4.5" />
  {:else if name === "alert"}
    <path d="M8 2.4L14 13H2L8 2.4Z" />
    <path d="M8 6.5v3M8 11.3v.1" />
  {:else if name === "split"}
    <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1.2" />
    <path d="M2.2 8h11.6" />
  {:else if name === "sliders"}
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    <circle cx="5.5" cy="4.5" r="1.4" fill="var(--bg-surface)" />
    <circle cx="10.5" cy="8" r="1.4" fill="var(--bg-surface)" />
    <circle cx="6.5" cy="11.5" r="1.4" fill="var(--bg-surface)" />
  {:else if name === "copy"}
    <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
    <path d="M3.5 10.5H3a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8h6.7a.8.8 0 0 1 .8.8v.5" />
  {:else if name === "image"}
    <rect x="2" y="2.5" width="12" height="11" rx="1.2" />
    <circle cx="5.6" cy="5.8" r="1.1" fill="currentColor" stroke="none" />
    <path d="M2.5 11.5l3.3-3.2 2.4 2.2 2.3-2.5 3 3.5" />
  {:else if name === "chevron-down"}
    <path d="M4.2 6.2L8 10l3.8-3.8" />
  {:else if name === "chevron-left"}
    <path d="M9.8 4.2L6 8l3.8 3.8" />
  {:else if name === "chevron-right"}
    <path d="M6.2 4.2L10 8l-3.8 3.8" />
  {:else if name === "book"}
    <path d="M2.5 3.5h4.2a1.8 1.8 0 0 1 1.3.6v9.2a1.6 1.6 0 0 0-1.3-.6H2.5V3.5Z" />
    <path d="M13.5 3.5H9.3a1.8 1.8 0 0 0-1.3.6v9.2a1.6 1.6 0 0 1 1.3-.6h4.2V3.5Z" />
  {:else if name === "list"}
    <path d="M5.5 4.2h8M5.5 8h8M5.5 11.8h8" />
    <circle cx="2.7" cy="4.2" r="0.8" fill="currentColor" stroke="none" />
    <circle cx="2.7" cy="8" r="0.8" fill="currentColor" stroke="none" />
    <circle cx="2.7" cy="11.8" r="0.8" fill="currentColor" stroke="none" />
  {:else if name === "sidebar-left"}
    <rect x="2" y="2.5" width="12" height="11" rx="1.4" />
    <path d="M6 2.5v11" />
  {:else if name === "sidebar-right"}
    <rect x="2" y="2.5" width="12" height="11" rx="1.4" />
    <path d="M10 2.5v11" />
  {:else if name === "tape"}
    <path d="M2 11.5L11.5 2" />
    <path d="M2 9v5h5" />
    <path d="M4.6 9.9l1 1M6.8 7.7l1 1M9 5.5l1 1" />
  {:else if name === "reset"}
    <path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5" />
    <path d="M4.5 1.8v2.9h2.9" />
  {:else if name === "flask"}
    <path d="M6.2 2h3.6M6.7 2v4.2L3 12.6a1 1 0 0 0 .9 1.4h8.2a1 1 0 0 0 .9-1.4L9.3 6.2V2" />
    <path d="M4.6 10h6.8" />
  {:else if name === "pointer"}
    <path d="M4 2.5l8 5.4-3.6.8 2 3.9-1.5.8-2-3.9L4 12V2.5Z" />
  {:else if name === "chart"}
    <path d="M2.5 2.5v11h11" />
    <path d="M4.5 11c2-6 4-6.5 5.5-3.5S12.5 5 13.5 4" />
  {:else if name === "more"}
    <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
  {:else if name === "expand"}
    <path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />
  {:else if name === "box-zoom"}
    <rect x="2.5" y="2.5" width="9.5" height="9.5" rx="1" stroke-dasharray="2.4 2" />
    <path d="M10.5 10.5L14 14" />
  {:else if name === "range"}
    <path d="M2.5 3.5v9M13.5 3.5v9M2.5 8h11M5 5.8L2.8 8 5 10.2M11 5.8L13.2 8 11 10.2" />
  {:else if name === "pin"}
    <circle cx="8" cy="6.2" r="3" />
    <path d="M8 9.2v4.3M6 13.5h4" />
  {:else if name === "lock"}
    <rect x="3.5" y="7.2" width="9" height="6.3" rx="1.2" />
    <path d="M5.5 7.2V5.2a2.5 2.5 0 0 1 5 0v2" />
  {:else if name === "unlock"}
    <rect x="3.5" y="7.2" width="9" height="6.3" rx="1.2" />
    <path d="M5.5 7.2V5.2a2.5 2.5 0 0 1 4.7-1.2" />
  {:else if name === "magnet"}
    <path d="M4 3v5a4 4 0 0 0 8 0V3M4 5.5h2.5M9.5 5.5H12" />
  {:else if name === "arrow-left"}
    <path d="M12.5 8h-9M6.5 4.5L3 8l3.5 3.5" />
  {:else if name === "arrow-right"}
    <path d="M3.5 8h9M9.5 4.5L13 8l-3.5 3.5" />
  {:else if name === "jump"}
    <path d="M3 8h8M8 4.8L11.2 8 8 11.2M13 3.5v9" />
  {/if}
</svg>
