import { commonCss } from "./common.js";

const dark = `
  color-scheme: dark;
  --bg: #0a0a0a; --surface: #171717; --subtle: #242424; --border: rgb(255 255 255 / .12);
  --text: #fafafa; --muted: #aaa; --hover: #d4d4d4; --code-bg: #141414;
  --shadow: rgb(0 0 0 / .2);
`;

export const QUIRE_CSS = `
${commonCss(".skin-quire")}
html.skin-quire {
  --bg: #fff; --surface: #fff; --subtle: #f5f5f5; --border: #e5e5e5;
  --text: #0a0a0a; --muted: #686868; --hover: #383838; --shadow: rgb(0 0 0 / .06);
  --accent: var(--text); --on-accent: var(--bg); --quote: var(--subtle);
  --code-bg: #191919; --code-text: #fafafa; --radius: 12px; --control: 10px;
  --masthead: 75rem; --index: 68rem;
}
@media (prefers-color-scheme: dark) {
  html.skin-quire:not([data-theme="light"]) { ${dark} }
}
html.skin-quire[data-theme="dark"] { ${dark} }

.skin-quire .braidlog-index-header { padding: clamp(3.75rem,7vw,6rem) 0 clamp(3rem,6vw,5rem); text-align: center; }
.skin-quire .braidlog-index-header h1 { max-width: 18ch; margin: auto; font-size: clamp(2.25rem, 6vw, 4rem); line-height: 1.1; font-weight: 800; }
.skin-quire .braidlog-index-description { max-width: 52ch; margin: 1.3rem auto 0; line-height: 1.6; text-wrap: balance; }
.skin-quire .braidlog-latest { margin-bottom: 1.45rem; align-items: flex-end; }
.skin-quire .braidlog-latest span { line-height: 38px; }
.skin-quire .braidlog-latest h2 { font-size: clamp(1.65rem,3vw,2.25rem); font-weight: 800; }
.skin-quire .braidlog-latest small { display: block; color: var(--muted); font: 600 .72rem/1.5 var(--mono); text-transform: uppercase; letter-spacing: .12em; margin-bottom: .45rem; }
.skin-quire .braidlog-posts-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 1.5rem; }
.skin-quire .braidlog-post-card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; overflow: hidden; box-shadow: 0 2px 5px var(--shadow); }
.skin-quire article.braidlog-post-card { display: flex; flex-direction: column; }
.skin-quire .braidlog-card-body { flex: 1; padding: 1.5rem; gap: .85rem; position: relative; }
.skin-quire .braidlog-card-title { font-size: clamp(1.28rem,1.7vw,1.5rem); font-weight: 750; }
.skin-quire .braidlog-card-title a::after { content: ""; position: absolute; inset: 0; }
.skin-quire .braidlog-card-excerpt { font-size: clamp(.9375rem, .35vw + .75rem, 1rem); }
.skin-quire .braidlog-card-meta { width: 100%; margin-top: auto; padding: .85rem 2.9rem 0 0; gap: .25rem .6rem; font-size: .8125rem; min-height: 3.1rem; }
.skin-quire .braidlog-card-meta img { border-radius: 50%; object-fit: cover; }
.skin-quire .braidlog-card-meta::after { content: "→"; position: absolute; bottom: 1.5rem; right: 1.5rem; border: 1px solid var(--border); color: var(--text); border-radius: 50%; width: 2.25rem; line-height: 2.125rem; text-align: center; font-size: 1.1rem; }
.skin-quire .braidlog-series-badge { padding: .2rem .65rem; border-radius: 2rem; background: var(--subtle); }
.skin-quire .braidlog-post-card:first-child .braidlog-card-meta::after,
.skin-quire .braidlog-post-card:is(:hover,:focus-within) .braidlog-card-meta::after { background: var(--text); color: var(--bg); }
.skin-quire .braidlog-posts-grid > :first-child { grid-column: 1/-1; }
.skin-quire .braidlog-posts-grid > :first-child .braidlog-card-title { font-size: clamp(1.6rem,2.55vw,2.2rem); line-height: 1.23; }
.skin-quire .braidlog-posts-grid > :first-child .braidlog-card-excerpt { font-size: 1.05rem; }
.skin-quire .braidlog-posts-grid .braidlog-card-body:only-child { padding-top: 2rem; }
.skin-quire .braidlog-posts-grid .braidlog-card-body:only-child::before { content: ""; width: 2rem; height: 3px; background: var(--text); margin-bottom: .65rem; }
.skin-quire section.braidlog-post-card { max-width: 46rem; margin: auto; box-shadow: 0 8px 32px var(--shadow); }
.skin-quire section .braidlog-card-body { gap: 0; }
.skin-quire section .braidlog-rss { background: var(--text); color: var(--bg); padding: .25rem 1.05rem; border-radius: var(--control); }
.skin-quire .braidlog-article-content h2 { font-weight: 800; }
.skin-quire .braidlog-article-meta { padding-bottom: 1.5rem; border-bottom: 1px solid var(--border); }
@media (min-width: 48rem) {
  .skin-quire .braidlog-posts-grid > :first-child { flex-direction: row; }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-media { flex: 0 0 55%; aspect-ratio: auto; position: relative; min-height: clamp(21rem,32vw,26rem); }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-media > * { position: absolute; inset: 0; }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-body { padding: clamp(1.6rem,3vw,2.6rem); gap: 1.15rem; justify-content: center; }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-meta::after { bottom: clamp(1.6rem,3vw,2.6rem); right: clamp(1.6rem,3vw,2.6rem); }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-body:only-child > :is(h2,p) { max-width: 46rem; }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-body:only-child h2 { font-size: clamp(2rem,3.5vw,2.85rem); }
}
@media (max-width: 60rem) {
  .skin-quire .braidlog-posts-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
@media (max-width: 42rem) {
  .skin-quire .braidlog-posts-grid { grid-template-columns: minmax(0,1fr); gap: 1.25rem; }
  .skin-quire .braidlog-latest { gap: .75rem; }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .skin-quire article.braidlog-post-card { transition: transform .2s, box-shadow .2s; }
  .skin-quire article.braidlog-post-card:hover { transform: translateY(-3px); box-shadow: 0 12px 32px var(--shadow); }
}
@media (max-width: 48rem) {
  .skin-quire .braidlog-index-header h1 { font-size: clamp(1.6rem, 6vw, 2.2rem); }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-title { font-size: 1.3rem; }
  .skin-quire .braidlog-posts-grid > :first-child .braidlog-card-excerpt { font-size: .9375rem; }
}
`;
