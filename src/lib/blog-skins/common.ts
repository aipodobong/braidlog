/** Shared reading and navigation rules, emitted only under the selected skin. */
export function commonCss(s: ".skin-quire" | ".skin-minrock" | ".skin-sotd"): string {
  return `
${s} { color-scheme: light; background: var(--bg); -webkit-text-size-adjust: 100%;
  --mono: ui-monospace, "SFMono-Regular", "JetBrains Mono", Menlo, Consolas, monospace;
  --serif: "Noto Serif KR", "Iowan Old Style", Georgia, "AppleMyungjo", "Batang", "Times New Roman", serif;
  --gutter: clamp(1.125rem, 4vw, 2.5rem);
}
${s} *, ${s} *::before, ${s} *::after { box-sizing: border-box; margin: 0; padding: 0; }
${s} body { min-height: 100vh; min-height: 100svh; display: flex; flex-direction: column;
  color: var(--text); background: var(--bg); line-height: 1.7; overflow-wrap: anywhere;
  font-family: "Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
${s} :is(h1,h2,h3,h4) { line-height: 1.32; letter-spacing: -.03em; text-wrap: balance; word-break: keep-all; }
${s} a { color: var(--accent); text-decoration: none; text-underline-offset: .22em; }
${s} a:hover { color: var(--hover); text-decoration: underline; }
${s} :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
${s} .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
${s} :is(img,video,iframe) { max-width: 100%; border: 0; display: block; }
${s} .braidlog-header { background: var(--bg); border-bottom: 1px solid var(--border); }
${s} .braidlog-header-inner { max-width: var(--masthead); margin: auto; display: flex; align-items: center; gap: clamp(.8rem,2vw,2rem); padding: .75rem var(--gutter); font-size: .875rem; }
${s} .braidlog-header a, ${s} .braidlog-rss { display: inline-flex; gap: .55rem; align-items: center; min-height: 38px; white-space: nowrap; color: var(--muted); }
${s} .braidlog-header .braidlog-brand { font: 700 1.25rem/1.3 var(--serif); letter-spacing: -.025em; min-width: 0; color: var(--text); text-decoration: none; }
${s} .braidlog-brand svg { flex: none; }
${s} .braidlog-brand span { overflow: hidden; text-overflow: ellipsis; }
${s} .braidlog-header .active { font-weight: 700; color: var(--text); }
${s} .braidlog-nav, ${s} .braidlog-lang-switch { display: flex; gap: 1.25rem; }
${s} .braidlog-lang-switch { font-size: .8125rem; gap: .75rem; }
${s} .braidlog-skin-switch { display: flex; margin-left: auto; border-radius: var(--control); background: var(--subtle); padding: 3px; font-size: .8125rem; }
${s} .braidlog-skin-switch a { padding: 0 .85rem; border-radius: calc(var(--control) - 2px); font-weight: 600; }
${s} .braidlog-skin-switch [aria-current], ${s} button, ${s} .braidlog-pagination .current { color: var(--on-accent); background: var(--accent); }
${s} .braidlog-main { width: min(calc(100% - 2 * var(--gutter)), clamp(42.5rem,65ch,45rem)); margin: 0 auto; padding: clamp(2.6rem,6vw,5rem) 0; font-size: clamp(.9375rem, .35vw + .75rem, 1.0625rem); }
${s} .braidlog-main.braidlog-main-index { width: min(calc(100% - 2 * var(--gutter)), var(--index)); padding-top: 0; }
${s} .braidlog-index-description { color: var(--muted); font-size: clamp(1rem,1.6vw,1.2rem); word-break: keep-all; text-wrap: pretty; }
${s} .braidlog-index-description:empty, ${s} .braidlog-card-excerpt:empty { display: none; }
${s} .braidlog-latest, ${s} .braidlog-actions { display: flex; gap: 1rem; align-items: baseline; scroll-margin-top: 2rem; }
${s} .braidlog-latest span { margin-left: auto; font-size: .875rem; color: var(--muted); }
${s} .braidlog-rss { color: var(--accent); font-size: .875rem; font-weight: 600; }
${s} .braidlog-card-body { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
${s} .braidlog-card-media { display: block; aspect-ratio: 16/9; background: var(--subtle); overflow: hidden; }
${s} .braidlog-card-media:focus-visible { outline-offset: -4px; }
${s} .braidlog-card-media > * { width: 100%; height: 100%; object-fit: cover; }
${s} .braidlog-card-title a { color: inherit; }
${s} .braidlog-card-excerpt { color: var(--muted); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; line-height: 1.65; word-break: keep-all; text-wrap: pretty; }
${s} .braidlog-card-meta, ${s} .braidlog-article-meta { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem 1rem; font-size: .875rem; color: var(--muted); }
${s} .braidlog-series-badge { display: inline-block; font-size: .8125rem; font-weight: 650; line-height: 1.6; color: var(--accent); }
${s} .braidlog-empty-art { color: var(--accent); margin-bottom: 1.2rem; }
${s} section.braidlog-post-card .braidlog-card-body { align-items: center; text-align: center; padding: clamp(2.5rem,5vw,4.5rem) 1rem; }
${s} section .braidlog-card-excerpt { margin-top: .65rem; font-size: .975rem; }
${s} section .braidlog-rss { margin-top: 1.4rem; }
${s} .braidlog-pagination { display: flex; flex-wrap: wrap; justify-content: center; gap: .35rem; margin-top: 3rem; font-size: .9375rem; }
${s} .braidlog-pagination > * { min-width: 40px; padding: .5rem; border-radius: var(--control); text-align: center; }

${s} .braidlog-article-title { margin: .35em 0 .55em; font-size: clamp(1.9rem, 4.5vw, 3rem); font-weight: 800; line-height: 1.22; }
${s} .braidlog-article-header { margin-bottom: 2.25rem; }
${s} .braidlog-article-content { line-height: 1.68; word-break: keep-all; }
${s} .braidlog-article-content :is(h1,h2,h3,h4) { margin: 2em 0 .7em; }
${s} .braidlog-article-content h2 { font-size: clamp(1.25rem, 4.6vw, 1.4rem); }
${s} .braidlog-article-content h3 { font-size: clamp(1.08rem, 3.8vw, 1.15rem); }
${s} .braidlog-article-content :is(p,ul,ol) { margin: .9em 0; }
${s} .braidlog-article-content :is(ul,ol) { padding-left: 1.45em; }
${s} .braidlog-article-content li { margin: .3em 0; }
${s} .braidlog-article-content a, ${s} .braidlog-affiliate-cta a { text-decoration: underline; }
${s} .braidlog-article-content a:hover { text-decoration-thickness: 2px; }
${s} blockquote { padding: 1rem 1.4rem; border-left: 4px solid var(--accent); border-radius: 0 var(--radius) var(--radius) 0; background: var(--quote); }
${s} .braidlog-article-content blockquote p { margin: .35rem 0; }
${s} :is(figure,pre,blockquote,.braidlog-video-wrapper,.braidlog-ad-slot) { margin: 1.8rem 0; }
${s} :is(code,pre) { font-family: var(--mono); letter-spacing: normal; }
${s} code { font-size: .875em; overflow-wrap: anywhere; word-break: break-word; padding: .12em .32em; border-radius: 4px; background: var(--subtle); }
${s} pre { max-width: 100%; min-width: 0; box-sizing: border-box; overflow-x: auto; font-size: clamp(12.5px, 3.3vw, 13px); line-height: 1.55; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; padding: 1.2rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-bg); color: var(--code-text); }
${s} pre code { font: inherit; font-size: inherit; line-height: inherit; white-space: inherit; word-break: inherit; overflow-wrap: inherit; padding: 0; background: transparent; }
${s} .braidlog-table-wrap { margin: 1.5rem 0; overflow-x: auto; }
${s} table { width: 100%; border-collapse: collapse; font-size: .925em; }
${s} table:not(.braidlog-table-wrap table) { display: block; overflow-x: auto; }
${s} :is(th,td) { border: 1px solid var(--border); padding: .65rem .9rem; vertical-align: top; text-align: left; word-break: keep-all; overflow-wrap: break-word; }
${s} th { background: var(--subtle); }
${s} .braidlog-article :is(video,img,iframe) { border-radius: var(--radius); margin: auto; }
${s} .braidlog-hero-image img, ${s} .braidlog-video-wrapper iframe { width: 100%; height: auto; }
${s} .braidlog-video-wrapper iframe { aspect-ratio: 16/9; }
${s} figcaption { text-align: center; font-size: .875rem; color: var(--muted); margin-top: .65rem; }
${s} hr { border: 0; border-top: 1px solid var(--border); margin: 2.5rem 0; }
${s} .braidlog-affiliate-cta, ${s} .braidlog-author-card { padding: 1.35rem; border-radius: var(--radius); background: var(--quote); }
${s} .braidlog-affiliate-cta { margin: 3rem 0 1.5rem; text-align: center; font-size: .9375rem; }
${s} :is(.braidlog-share,.braidlog-series-nav,.braidlog-author-links) { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem 1.25rem; font-size: .9rem; color: var(--muted); }
${s} :is(.braidlog-article-footer,.braidlog-sidebar) a { display: inline-block; padding: .5rem 0; }
${s} .braidlog-series-nav { justify-content: space-between; padding: 1rem 0; border-block: 1px solid var(--border); margin-bottom: 1rem; }
${s} .braidlog-sidebar { display: grid; grid-template-columns: minmax(0,1fr); gap: 2rem; margin-top: 2rem; font-size: 1rem; }
${s} .braidlog-newsletter { display: flex; gap: .55rem; }
${s} input, ${s} button { font: inherit; border-radius: var(--control); border: 1px solid var(--border); padding: .7rem 1rem; }
${s} input { flex: 1; min-width: 0; color: var(--text); background: var(--surface); border-color: var(--muted); }
${s} input::placeholder { color: var(--muted); }
${s} button { cursor: pointer; font-weight: 700; }
${s} button:hover { background: var(--hover); }
${s} .braidlog-author-avatar { float: left; width: 3rem; aspect-ratio: 1; object-fit: cover; border-radius: 50%; margin-right: 1rem; }
${s} .braidlog-author-info p { margin-top: .4rem; color: var(--muted); }
${s} .braidlog-recent:has(ul:empty) { display: none; }
${s} .braidlog-recent ul { list-style: none; margin-top: .6rem; }
${s} .braidlog-recent li { border-bottom: 1px solid var(--border); }
${s} .braidlog-footer { margin-top: auto; padding: 2rem var(--gutter); text-align: center; color: var(--muted); font-size: .8125rem; border-top: 1px solid var(--border); }
@media (max-width: 52rem) {
  ${s} .braidlog-header-inner { padding-block: .6rem; gap: .75rem; }
  ${s} .braidlog-header .braidlog-brand { font-size: 1rem; gap: .4rem; }
  ${s} .braidlog-brand svg { width: 24px; }
  ${s} .braidlog-nav a:not(:nth-child(2)), ${s}.braidlog-index .braidlog-nav, ${s} .braidlog-lang-switch .active { display: none; }
  ${s} .braidlog-skin-switch a { padding: 0 .58rem; }
}
@media (max-width: 48rem) {
  ${s} .braidlog-article-title { font-size: clamp(1.6rem, 6vw, 2.2rem); }
}
@media (max-width: 30rem) {
  ${s} .braidlog-header-inner { flex-wrap: wrap; gap: .25rem .85rem; font-size: .8125rem; }
  ${s} .braidlog-header .braidlog-brand { flex: 1; }
  ${s} .braidlog-skin-switch { order: 1; width: 100%; }
  ${s} .braidlog-skin-switch a { flex: 1; justify-content: center; padding: 0 .3rem; }
  ${s} .braidlog-series-nav { flex-direction: column; align-items: flex-start; }
  ${s} .braidlog-newsletter > * { padding-inline: .75rem; }
}
`;
}
