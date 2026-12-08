/** @jsxImportSource hono/jsx */
export function assetTags(scriptSrc: string, styleSrc: string | null): string {
  const style = styleSrc ? `<link rel="stylesheet" href="${styleSrc}">` : "";
  return `${style}<script type="module" src="${scriptSrc}"></script>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function homePage(scriptSrc: string, styleSrc: string | null): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>持仓线索墙</title>
  ${assetTags(scriptSrc, styleSrc)}
</head>
<body>
  <div id="app">
    <div class="loading-page" role="status" aria-live="polite">
      <section class="loading-card">
        <div class="loading-dots" aria-hidden="true"><i></i><i></i><i></i></div>
        <h1>正在准备线索墙</h1>
        <p>服务器正在生成板块、新闻和语料摘要。准备好后会自动进入线索墙。</p>
      </section>
    </div>
  </div>
</body>
</html>`;
}

export function portfolioPage(markdown: string, holding: string): string {
  const href = `/?holding=${encodeURIComponent(holding)}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>持仓结果</title>
</head>
<body>
  <main>
    <p><a href="${escapeHtml(href)}">在线索墙中打开</a></p>
    <pre>${escapeHtml(markdown)}</pre>
  </main>
</body>
</html>`;
}

export function docPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
</head>
<body>
  <main>
    <article>
      <h1>${escapeHtml(title)}</h1>
      <pre>${escapeHtml(body)}</pre>
    </article>
  </main>
</body>
</html>`;
}
