/* Archimaps iconography — Lucide icons (ISC, see assets/vendor/LICENSE.lucide)
   on a 24×24 grid. Each component kind uses the icon people already associate
   with it, drawn inside a small tile tinted by the kind's family. */
(function () {
  'use strict';

  // Lucide icon bodies, keyed by component kind (Lucide name in the comment).
  const ICONS = {
    service: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>', // server
    frontend: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M14 4v4"/><path d="M18 4v4"/><path d="M2 8h20"/>', // app-window
    gateway: '<path d="m10.586 5.414-5.172 5.172"/><path d="m18.586 13.414-5.172 5.172"/><path d="M6 12h12"/><circle cx="12" cy="20" r="2"/><circle cx="12" cy="4" r="2"/><circle cx="20" cy="12" r="2"/><circle cx="4" cy="12" r="2"/>', // waypoints
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>', // database
    cache: '<path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z"/>', // zap
    queue: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M21 9H3"/><path d="M21 15H3"/>', // rows-3
    topic: '<path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9"/><path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5"/><circle cx="12" cy="9" r="2"/><path d="M16.2 4.8c2 2 2.26 5.11.8 7.47"/><path d="M19.1 1.9a9.96 9.96 0 0 1 0 14.1"/><path d="M9.5 18h5"/><path d="m8 22 4-11 4 11"/>', // radio-tower
    storage: '<path d="M10 16h.01"/><path d="M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M21.946 12.013H2.054"/><path d="M6 16h.01"/>', // hard-drive
    'external-api': '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>', // globe
    container: '<path d="M22 7.7c0-.6-.4-1.2-.8-1.5l-6.3-3.9a1.72 1.72 0 0 0-1.7 0l-10.3 6c-.5.2-.9.8-.9 1.4v6.6c0 .5.4 1.2.8 1.5l6.3 3.9a1.72 1.72 0 0 0 1.7 0l10.3-6c.5-.3.9-1 .9-1.5Z"/><path d="M10 21.9V14L2.1 9.1"/><path d="m10 14 11.9-6.9"/><path d="M14 19.8v-8.1"/><path d="M18 17.5V9.4"/>', // container
    cluster: '<path d="M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3z"/><path d="m7 16.5-4.74-2.85"/><path d="m7 16.5 5-3"/><path d="M7 16.5v5.17"/><path d="M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5z"/><path d="m17 16.5-5-3"/><path d="m17 16.5 4.74-2.85"/><path d="M17 16.5v5.17"/><path d="M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0z"/><path d="M12 8 7.26 5.15"/><path d="m12 8 4.74-2.85"/><path d="M12 13.5V8"/>', // boxes
    function: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><path d="M9 17c2 0 2.8-1 2.8-2.8V10c0-2 1-3.3 3.2-3"/><path d="M9 11.2h5.7"/>', // square-function
    job: '<path d="M16 2v3"/><path d="M17 15.5v1.7l1 .625"/><path d="M21 8.936V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.935"/><path d="M3 9h9.873"/><path d="M8 2v3"/><circle cx="17" cy="17" r="5"/>', // calendar-clock
    environment: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9"/>', // cloud
    pipeline: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>', // workflow
    library: '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>', // library
    module: '<path d="M15.536 11.293a1 1 0 0 0 0 1.414l2.376 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z"/><path d="M2.297 11.293a1 1 0 0 0 0 1.414l2.377 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414L6.088 8.916a1 1 0 0 0-1.414 0z"/><path d="M8.916 17.912a1 1 0 0 0 0 1.415l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.415l-2.377-2.376a1 1 0 0 0-1.414 0z"/><path d="M8.916 4.674a1 1 0 0 0 0 1.414l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z"/>', // component
    application: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="M3.29 7 12 12l8.71-5"/><path d="m7.5 4.27 9 5.15"/>', // package
    area: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>', // layers
    entity: '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>', // table
    state: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>', // circle-dot
    actor: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>', // user
    repo: '<path d="M18 19a5 5 0 0 1-5-5v8"/><path d="M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5"/><circle cx="13" cy="12" r="2"/><circle cx="20" cy="19" r="2"/>', // folder-git-2
    system: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>', // network
    unknown: '<circle cx="12" cy="12" r="10"/><path d="M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>', // circle-help
  };

  // Interface glyphs used by the viewer chrome (also Lucide).
  const UI = {
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    ledger: '<path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9.5 8h5"/><path d="M9.5 12H16"/><path d="M9.5 16H14"/>', // notebook-text
    motion: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>', // activity
    theme: '<path d="M12 2v2"/><path d="M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715"/><path d="M16 12a4 4 0 0 0-4-4"/><path d="m19 5-1.256 1.256"/><path d="M20 12h2"/>', // sun-moon
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    fit: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>', // maximize
    relayout: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>', // layout-grid
    labels: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>', // tag
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', // x
    prev: '<path d="m15 18-6-6 6-6"/>', // chevron-left
    next: '<path d="m9 18 6-6-6-6"/>', // chevron-right
    sequence: '<path d="M6 3v18"/><path d="M18 3v18"/><path d="M6 8h10"/><path d="m14 6 2 2-2 2"/><path d="M18 15H8"/><path d="m10 13-2 2 2 2"/>', // lifelines with messages
    graph: '<circle cx="5" cy="6" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7.5 6h9"/><path d="m6.3 8.2 4.4 7.6"/><path d="m17.7 8.2-4.4 7.6"/>',
    trace: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>', // route
    impact: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49"/><path d="M7.76 16.24a6 6 0 0 1 0-8.49"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/>', // radio
    isolate: '<circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>', // scan
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    guide: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>', // book-open
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>', // shield-alert
    legend: '<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>', // list
    empty: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/><path d="m16 16-1.9-1.9"/>', // scan-search
  };

  const KIND_LABEL = {
    system: 'System', repo: 'Repository', application: 'Application', service: 'Service', frontend: 'Frontend', module: 'Module', area: 'Area', entity: 'Entity', actor: 'Caller', state: 'State',
    library: 'Library', database: 'Database', cache: 'Cache', queue: 'Queue', topic: 'Topic', storage: 'Storage', 'external-api': 'External API',
    gateway: 'Gateway', container: 'Container', cluster: 'Cluster', function: 'Function', job: 'Job', environment: 'Environment', pipeline: 'Pipeline', unknown: 'Unknown',
  };

  /** Five families tint the icon tiles, so kinds that play the same role read as a group. */
  const FAMILY = {
    service: 'compute', application: 'compute', function: 'compute', job: 'compute', module: 'compute', library: 'compute', area: 'compute', entity: 'data', state: 'messaging',
    frontend: 'edge', actor: 'edge', gateway: 'edge', 'external-api': 'edge',
    database: 'data', cache: 'data', storage: 'data',
    queue: 'messaging', topic: 'messaging',
    container: 'infra', cluster: 'infra', environment: 'infra', pipeline: 'infra', repo: 'infra', system: 'infra', unknown: 'infra',
  };
  const famColor = (kind, colors) => (colors.fam && colors.fam[FAMILY[kind] || 'infra']) || colors.ink2;

  const glyph = (body, stroke, sw) => `<g fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;

  /** A kind's icon inside its tinted tile, as a standalone square SVG. */
  function iconSvg(kind, colors, size) {
    const s = size || 32;
    const col = famColor(kind, colors);
    const body = ICONS[kind] || ICONS.unknown;
    const dash = kind === 'unknown' ? ' stroke-dasharray="2 2"' : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${s}" height="${s}">` +
      `<rect x=".5" y=".5" width="31" height="31" rx="7.5" fill="${col}" fill-opacity="${colors.tileOpacity || 0.12}" stroke="${col}" stroke-opacity="0.28"${dash}/>` +
      `<g transform="translate(6 6) scale(${20 / 24})">${glyph(body, col, 1.9)}</g></svg>`;
  }

  /** A chrome glyph (search, zoom…), stroked with currentColor. */
  function uiSvg(name, size) {
    const s = size || 18;
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${glyph(UI[name] || '', 'currentColor', 1.75)}</svg>`;
  }

  /** Node card artwork (tile + mono kind caption) used as the Cytoscape background image.
      The caption font is embedded (opts.fontCss) because SVG images cannot see page fonts. */
  // the small kind caption above a card's name; viewer.js sizes cards to fit it
  const CAPTION_PX = 11;
  function nodeSvg(kind, colors, opts) {
    const w = opts.width;
    const h = opts.height;
    const col = famColor(kind, colors);
    const caption = opts.caption && /\.\w+:\d+$/.test(opts.caption) ? opts.caption : (opts.caption || KIND_LABEL[kind] || kind).toUpperCase();
    const ty = (h - 32) / 2;
    const marks = [];
    // entry: arrow into a bar · exit: arrow out of a bar · stale: warm dot
    if (opts.entry) marks.push(`<path d="M${w - 26} 13h9M${w - 21} 9l4 4-4 4M${w - 13} 8v10" fill="none" stroke="${colors.accent2}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`);
    if (opts.exit) marks.push(`<path d="M${w - 26} 8v10M${w - 22} 13h9M${w - 17} 9l4 4-4 4" fill="none" stroke="${colors.ink3}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`);
    if (opts.stale) marks.push(`<circle cx="${w - 11}" cy="${h - 11}" r="3" fill="${colors.accent2}"/>`);
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      (opts.fontCss ? `<style>${opts.fontCss}</style>` : '') +
      `<rect x="12.5" y="${ty + 0.5}" width="31" height="31" rx="7.5" fill="${col}" fill-opacity="${colors.tileOpacity || 0.12}" stroke="${col}" stroke-opacity="0.4"/>` +
      `<g transform="translate(19 ${ty + 7}) scale(${18 / 24})">${glyph(ICONS[kind] || ICONS.unknown, col, 2)}</g>` +
      `<text x="56" y="${h / 2 - 5}" font-family="'Geist Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace" font-weight="500" font-size="${CAPTION_PX}" letter-spacing=".6" fill="${colors.ink2}">${caption.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>` +
      marks.join('') +
      `</svg>`
    );
  }

  window.ArchimapsIcons = { ICONS, UI, KIND_LABEL, FAMILY, CAPTION_PX, iconSvg, uiSvg, nodeSvg };
})();
