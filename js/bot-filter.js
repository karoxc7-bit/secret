/**
 * Link-preview crawlers + automation + honeypot signals.
 * Real in-app browsers (FBAN, Instagram app WebView, etc.) are NOT matched
 * by broad app names alone — only crawler/preview user-agents.
 */
const BOT_PATTERNS = [
  // Meta / Facebook / Instagram preview (not FBAN in-app)
  /facebookexternalhit/i,
  /facebookcatalog/i,
  /facebookbot/i,
  /facebot/i,
  /meta-externalagent/i,
  /meta-externalfetcher/i,
  // X / Twitter
  /twitterbot/i,
  // LinkedIn / Telegram / Discord / Slack
  /linkedinbot/i,
  /telegrambot/i,
  /discordbot/i,
  /slackbot/i,
  /slack-imgproxy/i,
  // Search / Apple
  /googlebot/i,
  /google-pagerenderer/i,
  /storebot-google/i,
  /googleother/i,
  /bingbot/i,
  /applebot/i,
  /duckduckbot/i,
  /yandexbot/i,
  /baiduspider/i,
  /petalbot/i,
  // Pinterest / Reddit / Snap / Skype
  /pinterestbot/i,
  /pinterest\/\d/i,
  /redditbot/i,
  /snap url preview/i,
  /snapchat/i,
  /skypeuripreview/i,
  // WhatsApp / Viber link preview (short crawler UAs — not in-app WebViews)
  /^WhatsApp\//i,
  /^Viber/i,
  // TikTok / ByteDance
  /bytespider/i,
  /bytédance/i,
  /bytedance/i,
  /tiktokspider/i,
  // Embed / share proxies
  /embedly/i,
  /iframely/i,
  /quora link preview/i,
  /vkshare/i,
  /tumblr/i,
  /bitlybot/i,
  /xing bot/i,
  /paperlibot/i,
  /flipboardproxy/i,
  /outbrain/i,
  /ifttt/i,
  /rogerbot/i,
  /showyoubot/i,
  /w3c_validator/i,
  // SEO / AI crawlers
  /semrushbot/i,
  /ahrefsbot/i,
  /dotbot/i,
  /mj12bot/i,
  /gptbot/i,
  /claudebot/i,
  /amazonbot/i,
  /ccbot/i,
  /anthropic-ai/i,
  /chatgpt-user/i,
  /perplexitybot/i,
  // Scripted HTTP clients
  /curl\//i,
  /^wget/i,
  /python-requests/i,
  /python-urllib/i,
  /axios\//i,
  /node-fetch/i,
  /go-http-client/i,
  /java\//i,
  /libwww-perl/i,
  /httpclient/i,
  /okhttp/i,
  /scrapy/i,
  /headlesschrome/i,
  /phantomjs/i,
  /selenium/i,
  /puppeteer/i,
  /playwright/i,
];

const BOT_LABELS = [
  { re: /facebook|facebot|meta-external/i, label: "Facebook" },
  { re: /twitterbot/i, label: "Twitter/X" },
  { re: /linkedinbot/i, label: "LinkedIn" },
  { re: /telegrambot/i, label: "Telegram" },
  { re: /discordbot/i, label: "Discord" },
  { re: /slack/i, label: "Slack" },
  { re: /whatsapp/i, label: "WhatsApp" },
  { re: /bytespider|bytedance|tiktok/i, label: "TikTok" },
  { re: /snap/i, label: "Snapchat" },
  { re: /pinterest/i, label: "Pinterest" },
  { re: /redditbot/i, label: "Reddit" },
  { re: /googlebot|google-page|storebot-google|googleother/i, label: "Google" },
  { re: /bingbot/i, label: "Bing" },
  { re: /applebot/i, label: "Apple" },
  { re: /gptbot|chatgpt|claudebot|anthropic|perplexity/i, label: "AI bot" },
  { re: /embedly|iframely|quora|vkshare|bitly/i, label: "Preview" },
  { re: /headless|phantom|selenium|puppeteer|playwright|webdriver/i, label: "Automation" },
];

export function isLinkPreviewBot(userAgent = navigator.userAgent) {
  const ua = userAgent || "";
  if (!ua.trim()) return true;
  return BOT_PATTERNS.some((re) => re.test(ua));
}

export function isAutomatedBrowser() {
  if (navigator.webdriver) return true;
  if (window.callPhantom || window._phantom) return true;
  if (window.__nightmare) return true;
  if (window.domAutomation || window.domAutomationController) return true;

  const ua = navigator.userAgent || "";
  if (/HeadlessChrome|PhantomJS|Selenium|Puppeteer|Playwright/i.test(ua)) {
    return true;
  }

  try {
    if (!navigator.languages || navigator.languages.length === 0) return true;
  } catch {
    /* ignore */
  }

  return false;
}

/** Skip tracking / permissions for crawlers and automation */
export function shouldSkipVisitorFlow() {
  return isLinkPreviewBot() || isAutomatedBrowser();
}

/** Human-readable source for admin badges */
export function botSourceLabel(visitOrUa) {
  const ua =
    typeof visitOrUa === "string"
      ? visitOrUa
      : visitOrUa?.device_info?.userAgent || "";
  for (const { re, label } of BOT_LABELS) {
    if (re.test(ua)) return label;
  }
  if (visitOrUa?.device_info?.honeypot?.hit) return "Honeypot";
  if (visitOrUa?.is_bot || visitOrUa?.device_info?.visitKind === "bot") {
    return "Bot";
  }
  return "Bot";
}

/**
 * Classify stored visit (DB flag + heuristics).
 * Crawler UA wins even if an older row was saved with is_bot=false.
 */
export function visitLooksLikeBot(visit) {
  if (!visit) return false;

  const di = visit.device_info || {};
  if (di.visitKind === "bot") return true;
  if (di.flags?.webdriver) return true;
  if (di.honeypot?.hit) return true;

  const ua = di.userAgent || "";
  if (isLinkPreviewBot(ua) || /HeadlessChrome|PhantomJS/i.test(ua)) {
    return true;
  }

  if (visit.is_bot === true) return true;
  if (visit.is_bot === false) return false;
  return false;
}
