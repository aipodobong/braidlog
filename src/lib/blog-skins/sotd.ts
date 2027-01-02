import { commonCss } from "./common.js";

const dark = `
  color-scheme: dark;
  --bg: #0B0B0C; --text: #F2F0EA; --accent: #E05A47;
  --muted: rgb(242 240 234 / .72); --border: rgb(242 240 234 / .14);
  --subtle: rgb(242 240 234 / .065); --code-bg: #151516;
`;

export const SOTD_CSS = `
${commonCss(".skin-sotd")}
html.skin-sotd {
  --bg: #FAFAF5; --text: #111111; --accent: #D14836;
  --muted: rgb(17 17 17 / .69); --border: rgb(17 17 17 / .16);
  --subtle: rgb(17 17 17 / .045); --code-bg: #111111; --code-text: #FAFAF5;
  --surface: var(--bg); --quote: transparent; --hover: var(--text); --on-accent: var(--bg);
  --radius: 0px; --control: 2px; --index: 76rem; --masthead: calc(var(--index) + 2 * var(--gutter));
}
@media (prefers-color-scheme: dark) {
  html.skin-sotd:not([data-theme="light"]) { ${dark} }
}
html.skin-sotd[data-theme="dark"] { ${dark} }

.skin-sotd body { word-break: keep-all; }
.skin-sotd a { color: var(--text); }
.skin-sotd a:hover, .skin-sotd .braidlog-article-content a, .skin-sotd .braidlog-affiliate-cta a {
  text-decoration: underline var(--accent); text-decoration-thickness: .07em;
}
.skin-sotd .braidlog-skin-switch { padding: 0; background: none; }
.skin-sotd .braidlog-skin-switch a { position: relative; }
.skin-sotd .braidlog-skin-switch a + a::before {
  content: ""; position: absolute; left: 0; height: .9em; border-left: 1px solid var(--border);
}
.skin-sotd .braidlog-skin-switch [aria-current], .skin-sotd .braidlog-pagination .current {
  background: none; color: var(--text); text-decoration: underline 2px var(--accent); text-underline-offset: .45em;
}
.skin-sotd :is(.braidlog-card-meta,.braidlog-article-meta,.braidlog-series-badge,.braidlog-latest h2,
  .braidlog-latest span,.braidlog-rss,.braidlog-pagination,.braidlog-share,figcaption,th,.braidlog-footer) {
  font: 500 .775rem/1.6 var(--mono); letter-spacing: .055em; text-transform: uppercase;
}
.skin-sotd :is(.braidlog-series-badge,.braidlog-rss) { color: var(--text); font-weight: 700; }
.skin-sotd .braidlog-rss svg, .skin-sotd li::marker { color: var(--accent); }

/* The masthead and the lead story share one display scale. */
.skin-sotd .braidlog-index-header { padding: clamp(3.5rem,7vw,7rem) 0; }
.skin-sotd .braidlog-index-header h1, .skin-sotd article:first-child .braidlog-card-title {
  font: 900 clamp(2.5rem, 7vw, 5.25rem)/1.05 var(--serif); letter-spacing: -.03em;
}
.skin-sotd .braidlog-index-description { max-width: 54ch; margin-top: 1.6rem; }
.skin-sotd .braidlog-latest { align-items: center; padding-block: .4rem; border-block: 1px solid var(--text); }
.skin-sotd .braidlog-latest h2 { font-weight: 700; letter-spacing: .12em; }
.skin-sotd .braidlog-posts-grid {
  counter-reset: story; display: grid; grid-template-columns: minmax(0,1fr); column-gap: clamp(1.5rem,3vw,3rem);
}
.skin-sotd article.braidlog-post-card {
  counter-increment: story; padding-block: clamp(1.65rem,3vw,2.75rem); border-bottom: 1px solid var(--border);
}
.skin-sotd .braidlog-card-media { margin-bottom: 1.6rem; }
.skin-sotd article .braidlog-card-body { flex-flow: row wrap; gap: .95rem 1rem; align-items: center; }
.skin-sotd article .braidlog-card-body::before {
  content: counter(story, decimal-leading-zero) / ""; font: 700 1.25rem/1 var(--mono); color: var(--accent);
}
.skin-sotd .braidlog-card-title { width: 100%; font: 700 clamp(1.2rem,2.15vw,2rem)/1.26 var(--serif); }
.skin-sotd .braidlog-card-title a { text-underline-offset: .12em; }
.skin-sotd .braidlog-card-excerpt { max-width: min(100%,65ch); }
.skin-sotd article:first-child .braidlog-card-excerpt { font-size: clamp(.9375rem, .4vw + .82rem, 1.25rem); line-height: 1.68; }
.skin-sotd .braidlog-card-meta { width: 100%; margin-top: .35rem; }
.skin-sotd section.braidlog-post-card { border-block: 1px solid var(--border); }
.skin-sotd section .braidlog-card-title { font-size: clamp(1.9rem,4vw,3.5rem); }
@media (min-width: 44rem) {
  .skin-sotd .braidlog-posts-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .skin-sotd .braidlog-post-card:first-child { grid-column: 1/-1; }
}
@media (min-width: 62rem) {
  .skin-sotd .braidlog-posts-grid { grid-template-columns: repeat(12,minmax(0,1fr)); }
  .skin-sotd .braidlog-post-card:first-child { grid-column: 1/9; grid-row: span 2; }
  .skin-sotd .braidlog-post-card:nth-child(2), .skin-sotd .braidlog-post-card:nth-child(3) { grid-column: 9/13; }
  .skin-sotd article:not(:first-child) .braidlog-card-media { aspect-ratio: 2.35; }
  .skin-sotd article:nth-child(n+4) { grid-column: 1/-1; display: grid; grid-template-columns: subgrid; align-items: center; }
  .skin-sotd article:nth-child(n+4) .braidlog-card-body { grid-area: 1/1/2/9; }
  .skin-sotd article:nth-child(n+4) .braidlog-card-media { grid-area: 1/9/2/13; margin: 0; }
  .skin-sotd article:nth-child(n+4) .braidlog-card-title { font-size: 2.5rem; }
}

.skin-sotd.braidlog-post .braidlog-main { width: min(65ch,100% - 2 * var(--gutter)); }
.skin-sotd .braidlog-article-header { padding-bottom: 1.75rem; border-bottom: 1px solid var(--border); }
.skin-sotd .braidlog-article-title { font: 900 clamp(2.3rem, 5.5vw, 4.25rem)/1.14 var(--serif); }
.skin-sotd :is(.braidlog-article-content,.braidlog-sidebar) :is(h1,h2,h3,h4) { font-family: var(--serif); }
.skin-sotd hr { border-color: var(--text); opacity: .28; }
.skin-sotd blockquote {
  margin-block: 1.6em; padding: .2em 0 .2em .9em; font: 700 1.6em/1.5 var(--serif);
  letter-spacing: -.025em; text-wrap: pretty;
}
.skin-sotd.lang-en blockquote { font-style: italic; }
.skin-sotd pre { padding: clamp(1.2rem,3vw,2rem); border-radius: 2px; }
.skin-sotd .braidlog-article-content :is(th,td) { border-inline: 0; }
.skin-sotd .braidlog-article-content img { width: 100%; height: auto; }
.skin-sotd figcaption:empty { display: none; }
@media (min-width: 48rem) {
  .skin-sotd .braidlog-hero-image, .skin-sotd .braidlog-article-content > :is(figure,img),
  .skin-sotd .braidlog-article-content > p > img:only-child {
    width: min(92vw,56rem); max-width: none; margin: 3rem calc(50% - min(46vw,28rem));
  }
}
.skin-sotd :is(.braidlog-affiliate-cta,.braidlog-author-card,.braidlog-newsletter,.braidlog-recent,.braidlog-ad-slot) {
  border-top: 1px solid var(--border); padding: 1.5rem 0 0;
}
.skin-sotd .braidlog-ad-slot { border-bottom: 1px solid var(--border); }
.skin-sotd .braidlog-author-avatar { border-radius: 0; }
.skin-sotd .braidlog-share { gap: .4rem 1rem; }
.skin-sotd .braidlog-share span { margin-right: auto; }
.skin-sotd .braidlog-newsletter button { background: var(--text); }
.skin-sotd .braidlog-newsletter button:hover { text-decoration: underline 2px var(--accent); text-underline-offset: .25em; }
@media (prefers-reduced-motion: no-preference) {
  .skin-sotd .braidlog-card-title a { transition: text-decoration-color .18s ease; text-decoration-line: underline; text-decoration-color: transparent; }
  .skin-sotd .braidlog-card-title a:hover { text-decoration-color: var(--accent); }
}
@media (max-width: 48rem) {
  .skin-sotd .braidlog-article-title, .skin-sotd .braidlog-index-header h1,
  .skin-sotd article:first-child .braidlog-card-title { font-size: clamp(1.6rem, 6vw, 2.2rem); }
}
`;
