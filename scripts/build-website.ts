import { mkdirSync, writeFileSync } from 'node:fs';
import pkg from '../package.json';
import config from '../mygo.config';

const repoSlug = config.updates!.github!;
const repo = `https://github.com/${repoSlug}`;
const [owner, name] = repoSlug.split('/');
const site = `https://${owner}.github.io/${name}/`;
const release = `${repo}/releases/tag/v${pkg.version}`;
const downloads = `${repo}/releases/download/v${pkg.version}`;
const mac = `${pkg.name}-${pkg.version}-arm64.dmg`;
const windows = `${pkg.name}-setup-${pkg.version}-amd64.exe`;

const pages = [
  {
    lang: 'en', locale: 'en_US', path: '', css: './', alternate: 'zh/', alternateLabel: '中文',
    title: 'Rockshin MD — Open-source Markdown editor for Mac and Windows',
    description: 'Write in Markdown with live formatting. Open local files, render Mermaid and math, and export PDF or HTML. Free for Apple Silicon Mac and Windows x64.',
    headline: 'Write in Markdown. See it take shape.',
    intro: 'Rockshin MD is a free, open-source editor for local Markdown files. See formatting as you type, then switch to source mode whenever you need it.',
    download: 'Download', source: 'Source code', screenshot: 'editor-en',
    caption: 'Rockshin MD editing a sample document in its English interface.',
    featuresHeading: 'A workspace for plain text',
    features: [
      ['Stay in the document', 'Move between files with tabs, the folder tree, and an outline. Right-click text, images, tables, or diagrams to edit them in place.'],
      ['See what you write', 'Preview Mermaid diagrams, math, tables, footnotes, and local images as you work.'],
      ['Share a finished copy', 'Export PDF or a single HTML file with offline math rendering. The Markdown source stays in your folder.'],
    ],
    downloadHeading: 'Download Rockshin MD', apple: 'Apple Silicon Mac', win: 'Windows x64',
    macRequirements: 'macOS 13 or later. Open the DMG and drag Rockshin MD to Applications.',
    windowsRequirements: 'Requires Microsoft Edge WebView2. Run the EXE installer.',
    macButton: 'Download DMG', windowsButton: 'Download EXE', releaseNotes: 'Release notes and checksums',
    faqHeading: 'Common questions',
    faq: [
      ['Where are my documents stored?', 'Rockshin MD opens and saves plain Markdown in your own folders. It does not require an account or upload documents. It contacts GitHub for update checks and connects to sources you choose to open, such as remote images.'],
      ['How do updates work?', 'Rockshin MD checks GitHub Releases automatically and offers signed updates. You can also check from the Rockshin MD app menu. The update archive is verified before installation.'],
      ['Why might my system show a publisher warning?', 'Rockshin MD signs the Mac app with its own release certificate. The app has no Apple notarization, so macOS may require approval in Privacy & Security the first time you open it. The Windows installer has no Authenticode signature. SHA-256 checksums are available with the release.'],
      ['What languages does the app support?', 'The interface follows the system language by default. You can also choose English or Simplified Chinese in Settings. Documents can be written in any language.'],
    ],
    issue: 'Report an issue',
  },
  {
    lang: 'zh-CN', locale: 'zh_CN', path: 'zh/', css: '../', alternate: '../', alternateLabel: 'English',
    title: 'Rockshin MD — macOS 与 Windows 开源 Markdown 编辑器',
    description: 'Rockshin MD 是一款免费、开源、本地优先的 Markdown 编辑器。支持即时预览、Mermaid、公式以及导出 PDF 和 HTML。',
    headline: 'Markdown 写作，<br>边写边看。',
    intro: 'Rockshin MD 是一款免费的开源 Markdown 编辑器。打开本地文件即可写作，排版随输入更新，也能随时切回源码模式。',
    download: '下载', source: '源代码', screenshot: 'editor', caption: 'Rockshin MD 打开示例文稿时的界面。',
    featuresHeading: '用纯文本写作和整理文稿',
    features: [
      ['在多个文稿间切换', '用标签页、文件树和大纲切换文稿，右键正文、图片、表格或图表即可就地编辑。'],
      ['编辑时就能看排版', '即时预览 Mermaid、公式、表格、脚注和本地图片。'],
      ['导出可分享的副本', '导出 PDF 或单文件 HTML，公式离线也能排版；Markdown 原稿仍保存在自己的文件夹。'],
    ],
    downloadHeading: '下载 Rockshin MD', apple: 'Apple 芯片 Mac', win: 'Windows x64',
    macRequirements: '需要 macOS 13 或以上版本。打开 DMG，再把 Rockshin MD 拖到「应用程序」。',
    windowsRequirements: '需要 Microsoft Edge WebView2。下载并运行 EXE 安装程序。',
    macButton: '下载 DMG', windowsButton: '下载 EXE', releaseNotes: '发行说明与校验和',
    faqHeading: '常见问题',
    faq: [
      ['文稿存在哪里？', 'Rockshin MD 在你选择的本地文件夹中打开和保存 Markdown，无需账号，也不会上传文稿。应用会连接 GitHub 检查更新，远程图片等资源会连接各自的来源。'],
      ['怎样检查更新？', 'Rockshin MD 会自动检查 GitHub Releases 并提示有签名的更新。也可以从 Rockshin MD 菜单选择「检查更新…」。安装前会校验更新归档。'],
      ['系统为什么可能提示未知发布者？', 'Mac 版使用 Rockshin MD 的专用发行证书签名。应用未经 Apple 公证，首次打开可能需要在「隐私与安全性」中点「仍要打开」。Windows 安装包没有 Authenticode 签名。发行页面提供安装包的 SHA-256 校验和。'],
      ['应用支持哪些语言？', '界面默认跟随系统语言，也可以在设置里选择英文或简体中文。文稿可用任意语言写作。'],
    ],
    issue: '反馈问题',
  },
];

for (const p of pages) {
  const url = site + p.path;
  const image = site + 'assets/' + p.screenshot + '.jpg';
  const structuredData = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', '@id': site + '#app',
    name: config.name, url, description: p.description, applicationCategory: 'ProductivityApplication',
    operatingSystem: 'macOS 13+ (Apple Silicon), Windows x64', softwareVersion: pkg.version,
    inLanguage: ['en', 'zh-CN'],
    downloadUrl: [`${downloads}/${mac}`, `${downloads}/${windows}`],
    screenshot: image, license: repo + '/blob/main/LICENSE', sameAs: repo,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  };
  const other = p.lang === 'en' ? 'zh-CN' : 'en';
  const dir = 'website/' + p.path;
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + 'index.html', `<!doctype html>
<html lang="${p.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${p.title}</title>
  <meta name="description" content="${p.description}">
  <link rel="canonical" href="${url}">
  <link rel="alternate" hreflang="en" href="${site}">
  <link rel="alternate" hreflang="zh-CN" href="${site}zh/">
  <link rel="alternate" hreflang="x-default" href="${site}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Rockshin MD">
  <meta property="og:locale" content="${p.locale}">
  <meta property="og:title" content="${p.title}">
  <meta property="og:description" content="${p.description}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:alt" content="${p.caption}">
  <meta property="og:image:width" content="1080">
  <meta property="og:image:height" content="780">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="${p.css}assets/icon.png" type="image/png">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400;6..72,600&amp;family=Public+Sans:wght@400;500;600&amp;display=swap">
  <link rel="stylesheet" href="${p.css}tokens.css">
  <link rel="stylesheet" href="${p.css}primitives.css">
  <link rel="stylesheet" href="${p.css}styles.css">
  <script type="application/ld+json">${JSON.stringify(structuredData)}</script>
</head>
<body>
  <header class="site-head">
    <div class="container">
      <a class="wordmark cluster" href="${p.css}"><img src="${p.css}assets/icon.png" width="36" height="36" alt="">Rockshin MD</a>
      <nav class="cluster"><a href="#download">${p.download}</a><a href="${repo}">GitHub</a><a href="${p.alternate}" hreflang="${other}" lang="${other}">${p.alternateLabel}</a></nav>
    </div>
  </header>
  <main>
    <section class="container hero">
      <div class="stack hero-copy">
        <h1>${p.headline}</h1>
        <p class="lead">${p.intro}</p>
        <div class="cluster"><a class="btn btn-primary" href="#download">${p.download}</a><a class="btn btn-ghost" href="${repo}">${p.source}</a></div>
      </div>
      <figure>
        <img src="${p.css}assets/${p.screenshot}.webp" alt="${p.caption}" width="1080" height="780" fetchpriority="high">
        <figcaption>${p.caption}</figcaption>
      </figure>
    </section>
    <section class="container ruled section stack">
      <h2>${p.featuresHeading}</h2>
      <div class="grid features">
        ${p.features.map(([heading, text]) => `<article><h3>${heading}</h3><p class="muted">${text}</p></article>`).join('\n        ')}
      </div>
    </section>
    <section class="container ruled section stack" id="download">
      <h2>${p.downloadHeading}</h2>
      <div class="grid downloads">
        <article class="card stack"><h3>${p.apple}</h3><p>${p.macRequirements}</p><a class="btn btn-primary" href="${downloads}/${mac}">${p.macButton}</a></article>
        <article class="card stack"><h3>${p.win}</h3><p>${p.windowsRequirements}</p><a class="btn" href="${downloads}/${windows}">${p.windowsButton}</a></article>
      </div>
      <p><a href="${release}">${p.releaseNotes}</a> · v${pkg.version}</p>
    </section>
    <section class="container ruled section faq">
      <h2>${p.faqHeading}</h2>
      <div>${p.faq.map(([question, answer]) => `<details><summary>${question}</summary><p>${answer}</p></details>`).join('\n        ')}</div>
    </section>
  </main>
  <footer class="site-footer"><div class="container"><span>Rockshin MD</span><nav class="cluster"><a href="${repo}/blob/main/LICENSE">MIT</a><a href="${repo}/issues/new">${p.issue}</a></nav></div></footer>
</body>
</html>
`);
}

writeFileSync('website/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${site}</loc></url>
  <url><loc>${site}zh/</loc></url>
</urlset>
`);
writeFileSync('website/robots.txt', `User-agent: *
Allow: /
Sitemap: ${site}sitemap.xml
`);
writeFileSync('website/llms.txt', `# Rockshin MD

> Rockshin MD is a free, open-source desktop Markdown editor licensed under MIT. It opens and saves plain Markdown files locally and uses GitHub Releases for signed updates.

- Current release: v${pkg.version}.
- Platforms: macOS 13 or later on Apple Silicon, and Windows x64 with WebView2.
- Editing: live formatting, source mode, tabs, a folder tree, outline, find and replace.
- Rendering: Mermaid diagrams, math, tables, footnotes, and local images. Export PDF or standalone HTML.
- App interface: English and Simplified Chinese, with the system language followed by default.

## Resources

- [English website](${site})
- [中文官网](${site}zh/)
- [Source and build instructions](${repo})
- [Official release and SHA-256 checksums](${release})
- [Apple Silicon DMG](${downloads}/${mac})
- [Windows x64 installer](${downloads}/${windows})
`);
