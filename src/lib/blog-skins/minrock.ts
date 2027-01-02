import { commonCss } from "./common.js";

const dark = `
  color-scheme: dark;
  --bg: #0f172a; --surface: #1e293b; --subtle: #334155; --border: #334155;
  --text: #f8fafc; --muted: #b1bfd2; --accent: #38bdf8; --hover: #7dd3fc;
  --on-accent: #0b1120; --code-bg: #0b1120; --selection: #164e63;
`;

export const MINROCK_CSS = `
${commonCss(".skin-minrock")}
html.skin-minrock {
  --bg: #f7f4ea; --surface: #fffdf8; --subtle: #eee7d5; --border: #e5dac1;
  --text: #292524; --muted: #57534e; --accent: #92400e; --hover: #78350f;
  --on-accent: #fffdf8; --code-bg: #292524; --code-text: #f5f5f4; --selection: #fde68a;
  --quote: var(--surface); --radius: 8px; --control: 6px; --masthead: 68rem; --index: 47.5rem;
  --serif: "Noto Serif KR", "Iowan Old Style", Georgia, "AppleMyungjo", "Batang", "Times New Roman", serif;
}
@media (prefers-color-scheme: dark) {
  html.skin-minrock:not([data-theme="light"]) { ${dark} }
}
html.skin-minrock[data-theme="dark"] { ${dark} }

.skin-minrock ::selection { background: var(--selection); color: var(--text); }
.skin-minrock body { letter-spacing: -.01em; }
.skin-minrock .braidlog-header-inner { padding-block: .6rem; }
.skin-minrock .braidlog-header .braidlog-brand { font-family: var(--serif); font-weight: 700; }
.skin-minrock .braidlog-nav { margin-left: auto; }
.skin-minrock .braidlog-index-header { padding: clamp(3rem,6vw,5.5rem) 0 clamp(2.3rem,4vw,3.5rem); border-bottom: 1px solid var(--border); }
.skin-minrock .braidlog-index-header h1 { max-width: 23ch; font: 700 clamp(2.3rem,4.5vw,3.35rem)/1.18 var(--serif); }
.skin-minrock .braidlog-index-description { max-width: 62ch; margin-top: 1.1rem; }
.skin-minrock .braidlog-actions { margin-top: 1.8rem; align-items: center; gap: .75rem; }
.skin-minrock .braidlog-actions a, .skin-minrock section .braidlog-rss { display: inline-flex; align-items: center; min-height: 44px; padding: .55rem 1.2rem; border-radius: var(--control); font-size: .9375rem; font-weight: 650; }
.skin-minrock .braidlog-actions a:first-child, .skin-minrock section .braidlog-rss { background: var(--accent); color: var(--on-accent); }
.skin-minrock .braidlog-actions a:first-child:hover, .skin-minrock section .braidlog-rss:hover { background: var(--hover); }
.skin-minrock .braidlog-actions .braidlog-rss { color: var(--text); background: var(--surface); border: 1px solid var(--border); }
.skin-minrock .braidlog-latest { margin-top: clamp(2.5rem,5vw,4rem); }
.skin-minrock .braidlog-latest h2 { padding-bottom: .35rem; border-bottom: 1px solid var(--accent); font-size: 1.35rem; }
.skin-minrock .braidlog-posts-grid { display: grid; grid-template-columns: minmax(0,1fr); }
.skin-minrock .braidlog-post-card { border-bottom: 1px solid var(--border); }
.skin-minrock article.braidlog-post-card { padding: clamp(1.85rem,4vw,2.6rem) 0; }
.skin-minrock .braidlog-card-media { border-radius: var(--radius); margin-bottom: 1.6rem; }
.skin-minrock .braidlog-card-body { gap: .7rem; }
.skin-minrock .braidlog-card-meta { order: -1; }
.skin-minrock time { font: .8125rem/1.6 var(--mono); letter-spacing: .015em; text-transform: uppercase; }
.skin-minrock .braidlog-card-title { font-size: clamp(1.32rem,2.35vw,1.65rem); line-height: 1.4; }
.skin-minrock .braidlog-card-title a:hover { color: var(--hover); text-decoration-thickness: 1px; }
.skin-minrock .braidlog-card-excerpt { font-size: 1.05rem; line-height: 1.75; }
.skin-minrock .braidlog-card-body .braidlog-series-badge { order: 1; }
.skin-minrock .braidlog-series-badge::before { content: "#"; }
.skin-minrock section .braidlog-card-body { gap: 0; }
.skin-minrock section .braidlog-card-title { font-family: var(--serif); }
@media (min-width: 40rem) {
  .skin-minrock section.braidlog-post-card .braidlog-card-body { display: grid; grid-template-columns: 1fr auto; text-align: left; padding-inline: 0; }
  .skin-minrock .braidlog-empty-art { grid-area: 1 / 2 / 4; width: 9rem; height: auto; align-self: center; margin: 0 1.5rem; }
  .skin-minrock section .braidlog-rss { justify-self: start; }
}
.skin-minrock .braidlog-article-title, .skin-minrock .braidlog-article-content h2 { font-family: var(--serif); line-height: 1.38; }
.skin-minrock .braidlog-article-content h2 { padding-bottom: .4rem; border-bottom: 1px solid var(--border); }
.skin-minrock .braidlog-article-content li::marker { color: var(--accent); }
.skin-minrock.lang-en blockquote { font-family: var(--serif); font-size: 1.1em; font-style: italic; }
.skin-minrock :is(.braidlog-author-card,.braidlog-affiliate-cta) { border: 1px solid var(--border); }
.skin-minrock .braidlog-footer { border: 0; }
`;
