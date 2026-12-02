import type { Express, Request, Response } from 'express';
import {
  type FestivalFeaturedProduct,
  type FestivalThemeRuntimePayload,
  buildFestivalStorefrontCss,
  buildFestivalThemePayload,
  isValidFestivalThemeId,
  normalizeFestivalThemeConfig,
  normalizeShopPreviewOrigin,
  rewriteShopifyHtmlForFestivalPreview,
  sanitizePreviewPath,
} from '../src/lib/festivalThemes.js';
import { buildChristmasStringLightsRuntimeJs } from '../src/lib/christmasStringLights.js';
import { buildSantaRoamerRuntimeJs } from '../src/lib/santaRoamer.js';
import { buildWinterCardSnowRuntimeJs } from '../src/lib/winterCardSnow.js';
import { buildBakeryStorefrontSchema } from '../src/lib/geoSeo.js';
import {
  buildProductJsonLd,
  computeSeoAudit,
  createSampleCatalogProducts,
  evaluateProductForPincode,
  extractClientIpFromHeaders,
  extractPincodeFromIpGeo,
  extractPincodeFromReverseGeocode,
  normalizeIndianPincode,
  normalizeStorefrontOrigin,
  parsePincodeListInput,
  renderBulkSeoTemplate,
  slugifyProductHandle,
} from '../src/lib/storefrontRules.js';
import type {
  PincodeAutoDetectResult,
  PincodeRuleMode,
  ProductCatalogItem,
  StorefrontConfig,
} from '../src/lib/types.js';
import { checkDelhiveryPincodeServiceability } from './delhivery.js';
import {
  fetchShopifyProducts,
  installShopifyScriptTag,
  syncShopifyFestivalThemeAsset,
  uninstallShopifyScriptTag,
  updateShopifyProductSeo,
} from './shopify.js';
import { store } from './store.js';

function setPublicCors(res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

const ipGeoCache = new Map<string, { result: PincodeAutoDetectResult; expiresAtMs: number }>();
const indiaPostPinCache = new Map<string, { city: string; state: string; expiresAtMs: number }>();
const indiaPostCityCache = new Map<
  string,
  { pincode: string; city: string; state: string; expiresAtMs: number }
>();
const storefrontHtmlPreviewCache = new Map<
  string,
  { html: string; finalOrigin: string; expiresAtMs: number }
>();
const storefrontLiveProductsCache = new Map<
  string,
  { products: FestivalFeaturedProduct[]; expiresAtMs: number }
>();

async function fetchLiveStorefrontCatalogForBanner(
  storeOrigin: string,
  localProducts: ProductCatalogItem[]
): Promise<FestivalFeaturedProduct[]> {
  const merged = new Map<string, FestivalFeaturedProduct>();

  for (const p of localProducts || []) {
    if (p.status === 'active' && p.handle && p.imageUrl && /^https?:\/\//i.test(p.imageUrl)) {
      merged.set(p.handle.toLowerCase(), {
        id: p.id,
        title: p.title,
        handle: p.handle,
        price: p.price,
        currency: p.currency || 'INR',
        imageUrl: p.imageUrl,
        productType: p.productType,
        tags: p.tags,
      });
    }
  }

  const cleanOrigin = normalizeShopPreviewOrigin(storeOrigin);
  const now = Date.now();
  let cached = storefrontLiveProductsCache.get(cleanOrigin);
  if (!cached || cached.expiresAtMs <= now) {
    try {
      const res = await fetch(`${cleanOrigin}/products.json?limit=50`, {
        redirect: 'follow',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'OrderPulse-Storefront/1.0',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          products?: Array<{
            id?: number | string;
            title?: string;
            handle?: string;
            product_type?: string;
            tags?: string[] | string;
            images?: Array<{ src?: string }>;
            variants?: Array<{ price?: string }>;
          }>;
        };
        const liveList: FestivalFeaturedProduct[] = [];
        for (const raw of json.products || []) {
          const img = raw.images?.[0]?.src || '';
          const handle = String(raw.handle || '').trim();
          const title = String(raw.title || '').trim();
          if (!handle || !title || !img) continue;
          liveList.push({
            id: `shopify-${raw.id ?? handle}`,
            title,
            handle,
            price: String(raw.variants?.[0]?.price || ''),
            currency: 'INR',
            imageUrl: img,
            productType: String(raw.product_type || ''),
            tags: Array.isArray(raw.tags) ? raw.tags.join(', ') : String(raw.tags || ''),
          });
        }
        cached = { products: liveList, expiresAtMs: now + 5 * 60_000 };
        storefrontLiveProductsCache.set(cleanOrigin, cached);
      }
    } catch {
      // Non-fatal fallback to local synced catalog
    }
  }

  for (const item of cached?.products || []) {
    const key = item.handle.toLowerCase();
    if (!merged.has(key)) merged.set(key, item);
  }

  return Array.from(merged.values());
}

async function lookupIndiaPostByPincode(
  pincode: string
): Promise<{ city: string; state: string } | null> {
  const clean = normalizeIndianPincode(pincode);
  if (!clean) return null;
  const cached = indiaPostPinCache.get(clean);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { city: cached.city, state: cached.state };
  }
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${clean}`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Array<{
      Status?: string;
      PostOffice?: Array<{ District?: string; Division?: string; State?: string }>;
    }>;
    const po = raw?.[0]?.PostOffice?.[0];
    if (!po) return null;
    const city = String(po.District || po.Division || '').trim();
    const state = String(po.State || '').trim();
    if (city || state) {
      indiaPostPinCache.set(clean, { city, state, expiresAtMs: Date.now() + 60 * 60_000 });
      return { city, state };
    }
  } catch {
    // Non-fatal fallback
  }
  return null;
}

async function lookupIndiaPostByCity(
  cityName: string
): Promise<{ pincode: string; city: string; state: string } | null> {
  const cleanCity = (cityName || '').replace(/[^a-zA-Z\s-]/g, '').trim();
  if (cleanCity.length < 3) return null;
  const cacheKey = cleanCity.toLowerCase();
  const cached = indiaPostCityCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { pincode: cached.pincode, city: cached.city, state: cached.state };
  }
  try {
    const res = await fetch(
      `https://api.postalpincode.in/postoffice/${encodeURIComponent(cleanCity)}`,
      { signal: AbortSignal.timeout(3000) }
    );
    if (!res.ok) return null;
    const raw = (await res.json()) as Array<{
      Status?: string;
      PostOffice?: Array<{
        Name?: string;
        Pincode?: string;
        District?: string;
        State?: string;
        DeliveryStatus?: string;
      }>;
    }>;
    const offices = raw?.[0]?.PostOffice;
    if (!Array.isArray(offices) || offices.length === 0) return null;
    const preferred =
      offices.find(
        (o) =>
          normalizeIndianPincode(o.Pincode || '') &&
          String(o.DeliveryStatus || '').toLowerCase() === 'delivery'
      ) || offices.find((o) => normalizeIndianPincode(o.Pincode || ''));
    const pin = preferred ? normalizeIndianPincode(preferred.Pincode || '') : '';
    if (!pin) return null;
    const result = {
      pincode: pin,
      city: String(preferred?.District || cleanCity).trim(),
      state: String(preferred?.State || '').trim(),
    };
    indiaPostCityCache.set(cacheKey, { ...result, expiresAtMs: Date.now() + 60 * 60_000 });
    return result;
  } catch {
    return null;
  }
}

async function detectPincodeFromIp(clientIp: string): Promise<PincodeAutoDetectResult> {
  const cacheKey = clientIp || '__self__';
  const cached = ipGeoCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.result;
  }

  const endpoints = clientIp
    ? [
        `https://ipwho.is/${encodeURIComponent(clientIp)}`,
        `https://ipapi.co/${encodeURIComponent(clientIp)}/json/`,
      ]
    : ['https://ipwho.is/', 'https://ipapi.co/json/'];

  let fallbackIndiaCity = '';
  let fallbackIndiaState = '';

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        headers: { Accept: 'application/json', 'User-Agent': 'OrderPulse-Storefront/1.0' },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      const parsed = extractPincodeFromIpGeo(json);
      if (parsed.isIndia && parsed.pincode) {
        const hit: PincodeAutoDetectResult = {
          ok: true,
          detected: true,
          pincode: parsed.pincode,
          city: parsed.city,
          state: parsed.state,
          source: 'ip_geo',
        };
        ipGeoCache.set(cacheKey, { result: hit, expiresAtMs: Date.now() + 15 * 60_000 });
        return hit;
      }
      if (parsed.isIndia && parsed.city && !fallbackIndiaCity) {
        fallbackIndiaCity = parsed.city;
        fallbackIndiaState = parsed.state;
      }
    } catch {
      // Try next geo provider
    }
  }

  if (fallbackIndiaCity) {
    const cityPin = await lookupIndiaPostByCity(fallbackIndiaCity);
    if (cityPin) {
      const hit: PincodeAutoDetectResult = {
        ok: true,
        detected: true,
        pincode: cityPin.pincode,
        city: cityPin.city || fallbackIndiaCity,
        state: cityPin.state || fallbackIndiaState,
        source: 'india_post',
      };
      ipGeoCache.set(cacheKey, { result: hit, expiresAtMs: Date.now() + 15 * 60_000 });
      return hit;
    }
  }

  const miss: PincodeAutoDetectResult = {
    ok: true,
    detected: false,
    pincode: '',
    city: fallbackIndiaCity,
    state: fallbackIndiaState,
    source: 'none',
    reason: 'Could not auto-detect an Indian pincode from network IP — use GPS or enter manually.',
  };
  ipGeoCache.set(cacheKey, { result: miss, expiresAtMs: Date.now() + 2 * 60_000 });
  return miss;
}

export function buildStorefrontWidgetScript(
  origin: string,
  preloadedTheme?: FestivalThemeRuntimePayload | null
): string {
  const safeOrigin = JSON.stringify(origin);
  const safePreloadedTheme = preloadedTheme
    ? JSON.stringify(preloadedTheme)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
    : 'null';
  return `(function () {
  var APP_ORIGIN = ${safeOrigin};
  var PRELOADED_FESTIVAL_THEME = ${safePreloadedTheme};
  var STORAGE_KEY = 'orderpulse_customer_pincode';
  var SOURCE_KEY = 'orderpulse_customer_pincode_source';
  var rootEl = document.getElementById('orderpulse-pincode-bar');
  if (rootEl && rootEl.getAttribute('data-app-origin')) {
    APP_ORIGIN = rootEl.getAttribute('data-app-origin').replace(/\\/+$/, '');
  }

  var isUpdatingOrderPulseDom = false;
  var FESTIVAL_CACHE_KEY = 'orderpulse_festival_cache_v3';

  function cleanupPincodeAttachments() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(SOURCE_KEY);
    } catch (e) {}

    var idsToRemove = [
      'orderpulse-pincode-bar',
      'op-pdp-delivery-note',
      'op-geo-zone-strip'
    ];
    for (var i = 0; i < idsToRemove.length; i++) {
      var el = document.getElementById(idsToRemove[i]);
      if (el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }

    var selectorNodes = document.querySelectorAll('.op-checkout-pincode-box, .op-unavail-badge');
    for (var j = 0; j < selectorNodes.length; j++) {
      var node = selectorNodes[j];
      if (node && node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }
  }

  function injectHeadSeoSchema(payload) {
    if (!payload) return;
    if (payload.bakeryGeoSchema && !document.getElementById('op-geo-bakery-schema')) {
      var geoLd = document.createElement('script');
      geoLd.id = 'op-geo-bakery-schema';
      geoLd.type = 'application/ld+json';
      geoLd.textContent = JSON.stringify(payload.bakeryGeoSchema);
      (document.head || document.documentElement).appendChild(geoLd);
    }

    var config = payload.storefrontConfig || {};
    var pdpMatch = window.location.pathname.match(/\\/products\\/([^/?#]+)/);
    if (pdpMatch && config.enableJsonLdSchema !== false && !document.getElementById('op-jsonld-schema')) {
      var pdpHandle = decodeURIComponent(pdpMatch[1]);
      var products = payload.products || [];
      for (var k = 0; k < products.length; k++) {
        if (products[k] && products[k].handle === pdpHandle && products[k].jsonLd) {
          var ld = document.createElement('script');
          ld.id = 'op-jsonld-schema';
          ld.type = 'application/ld+json';
          ld.textContent = JSON.stringify(products[k].jsonLd);
          (document.head || document.documentElement).appendChild(ld);
          break;
        }
      }
    }
  }

  var opAppliedThemeSig = '';
${buildSantaRoamerRuntimeJs()}
${buildWinterCardSnowRuntimeJs()}
${buildChristmasStringLightsRuntimeJs()}

  function buildFestivalThemeSig(ft) {
    if (!ft || !ft.enabled) return 'off';
    return [
      ft.presetId || '',
      ft.css ? ft.css.length : 0,
      ft.show3DBackground ? 1 : 0,
      ft.showAnnouncementBar ? 1 : 0,
      ft.bannerText || '',
      ft.badgeText || '',
      ft.showHeroBanner ? 1 : 0,
      ft.heroBannerHtml ? ft.heroBannerHtml.length : 0,
      ft.show3DArticles ? 1 : 0,
      ft.enableFestiveEffects ? 1 : 0,
      ft.show3DCardSnow !== false ? 1 : 0,
      ft.roamerHtml ? ft.roamerHtml.length : 0
    ].join('|');
  }

  function saveFestivalCache(ft) {
    try {
      if (ft && ft.enabled && ft.css) {
        var serialized = JSON.stringify(ft);
        try { localStorage.setItem(FESTIVAL_CACHE_KEY, serialized); } catch (e) {}
        try { sessionStorage.setItem(FESTIVAL_CACHE_KEY, serialized); } catch (e) {}
      } else {
        try { localStorage.removeItem(FESTIVAL_CACHE_KEY); } catch (e) {}
        try { sessionStorage.removeItem(FESTIVAL_CACHE_KEY); } catch (e) {}
      }
    } catch (e) {}
  }

  function loadFestivalCache() {
    try {
      var raw = null;
      try { raw = localStorage.getItem(FESTIVAL_CACHE_KEY); } catch (e) {}
      if (!raw) {
        try { raw = sessionStorage.getItem(FESTIVAL_CACHE_KEY); } catch (e) {}
      }
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.enabled && parsed.css ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function removeFestivalTheme() {
    opAppliedThemeSig = 'off';
    isUpdatingOrderPulseDom = true;
    try {
      stopSantaRoamer();
      removeWinterCardSnow();
      unmountFestivalStringLights();
      var ids = [
        'orderpulse-festival-theme-css',
        'orderpulse-festival-bg-3d',
        'orderpulse-festival-banner',
        'orderpulse-festival-garland',
        'orderpulse-festival-hero',
        'orderpulse-festival-fx',
        'orderpulse-festival-roamer'
      ];
      for (var k = 0; k < ids.length; k++) {
        var node = document.getElementById(ids[k]);
        if (node && node.parentNode) node.parentNode.removeChild(node);
      }
      try {
        document.documentElement.removeAttribute('data-orderpulse-festival');
        window.__OP_BAKED_THEME_SIG = '';
      } catch (e) {}
    } finally {
      isUpdatingOrderPulseDom = false;
    }
  }

  function applyFestivalTheme(ft, fromCache) {
    if (document.querySelector('script[data-op-festival-preview-bridge="1"]')) {
      return;
    }
    if (!ft) {
      return;
    }
    if (!ft.enabled || !ft.css) {
      // Never wipe a baked Shopify theme or cached festival theme if a cold serverless container failed to hydrate from cloud
      if (ft.authoritative === false) {
        return;
      }
      if (!fromCache) saveFestivalCache(null);
      removeFestivalTheme();
      return;
    }
    if (!fromCache) saveFestivalCache(ft);

    var nextSig = buildFestivalThemeSig(ft);
    if (
      (nextSig === opAppliedThemeSig || (window.__OP_BAKED_THEME_SIG && nextSig === window.__OP_BAKED_THEME_SIG)) &&
      document.getElementById('orderpulse-festival-theme-css')
    ) {
      opAppliedThemeSig = nextSig;
      try { mountWinterCardSnow(ft); } catch (e) {}
      try { mountFestivalStringLights(ft); } catch (e) {}
      return;
    }
    opAppliedThemeSig = nextSig;

    isUpdatingOrderPulseDom = true;
    try {
      var styleEl = document.getElementById('orderpulse-festival-theme-css');
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'orderpulse-festival-theme-css';
        (document.head || document.documentElement).appendChild(styleEl);
      }
      if (styleEl.textContent !== ft.css) {
        styleEl.textContent = ft.css;
      }

      try {
        document.documentElement.setAttribute('data-orderpulse-festival', ft.presetId || 'festive');
      } catch (e) {}

      var existingBg3d = document.getElementById('orderpulse-festival-bg-3d');
      if (ft.show3DBackground && ft.background3DHtml && document.body) {
        var bgSig = (ft.presetId || '') + ':' + ft.background3DHtml.length;
        if (!existingBg3d) {
          existingBg3d = document.createElement('div');
          existingBg3d.id = 'orderpulse-festival-bg-3d';
          existingBg3d.setAttribute('aria-hidden', 'true');
          document.body.insertBefore(existingBg3d, document.body.firstChild);
        }
        if (existingBg3d.getAttribute('data-op-sig') !== bgSig) {
          existingBg3d.setAttribute('data-op-sig', bgSig);
          existingBg3d.innerHTML = ft.background3DHtml;
        }
      } else if (existingBg3d && existingBg3d.parentNode) {
        existingBg3d.parentNode.removeChild(existingBg3d);
      }

      var bannerDismissKey = 'op_fest_banner_closed_' + (ft.presetId || 'festive');
      var bannerDismissed = false;
      try {
        bannerDismissed = sessionStorage.getItem(bannerDismissKey) === '1';
      } catch (e) {}

      var existingBanner = document.getElementById('orderpulse-festival-banner');
      if (ft.showAnnouncementBar && ft.bannerText && !bannerDismissed && document.body) {
        var bannerSig = (ft.badgeText || '') + '|' + (ft.bannerText || '');
        if (!existingBanner) {
          existingBanner = document.createElement('div');
          existingBanner.id = 'orderpulse-festival-banner';
          existingBanner.style.cssText =
            'position:relative;z-index:2147482500;width:100%;padding:9px 38px 9px 14px;text-align:center;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;line-height:1.4;letter-spacing:0.01em;box-sizing:border-box;';
          document.body.insertBefore(existingBanner, document.body.firstChild);
        }
        if (existingBanner.getAttribute('data-op-sig') !== bannerSig) {
          existingBanner.setAttribute('data-op-sig', bannerSig);
          var safeBadge = String(ft.badgeText || '').replace(/</g, '&lt;');
          var safeText = String(ft.bannerText || '').replace(/</g, '&lt;');
          existingBanner.innerHTML =
            (safeBadge
              ? '<span style="display:inline-block;margin-right:8px;padding:2px 8px;border-radius:4px;background:rgba(0,0,0,0.16);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">' +
                safeBadge +
                '</span>'
              : '') +
            '<span>' +
            safeText +
            '</span>' +
            '<button type="button" id="op-fest-banner-close" aria-label="Close festive banner" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);background:transparent;border:none;color:inherit;font-size:16px;font-weight:700;cursor:pointer;padding:2px 6px;opacity:0.8;">&times;</button>';
          var closeBtn = document.getElementById('op-fest-banner-close');
          if (closeBtn) {
            closeBtn.onclick = function () {
              try {
                sessionStorage.setItem(bannerDismissKey, '1');
              } catch (e) {}
              if (existingBanner && existingBanner.parentNode) {
                existingBanner.parentNode.removeChild(existingBanner);
              }
            };
          }
        }
      } else if (existingBanner && existingBanner.parentNode) {
        existingBanner.parentNode.removeChild(existingBanner);
      }

      var existingGarland = document.getElementById('orderpulse-festival-garland');
      if (ft.show3DArticles && ft.garlandHtml && document.body) {
        var garlandSig = (ft.presetId || '') + ':' + ft.garlandHtml.length;
        if (!existingGarland) {
          existingGarland = document.createElement('div');
          existingGarland.id = 'orderpulse-festival-garland';
          var headerGroup = document.querySelector('.shopify-section-group-header-group, header.header, .header-wrapper');
          if (headerGroup && headerGroup.parentNode) {
            headerGroup.parentNode.insertBefore(existingGarland, headerGroup.nextSibling);
          } else {
            document.body.insertBefore(existingGarland, document.body.firstChild);
          }
        }
        if (existingGarland.getAttribute('data-op-sig') !== garlandSig) {
          existingGarland.setAttribute('data-op-sig', garlandSig);
          existingGarland.innerHTML = ft.garlandHtml;
        }
      } else if (existingGarland && existingGarland.parentNode) {
        existingGarland.parentNode.removeChild(existingGarland);
      }

      // Show Auto-Product 3D Hero Showcase Banner on homepage & collections
      var isHomeOrCollection = window.location.pathname === '/' || window.location.pathname.indexOf('/collections') === 0;
      var existingHero = document.getElementById('orderpulse-festival-hero');
      if (ft.showHeroBanner && ft.heroBannerHtml && isHomeOrCollection && document.body) {
        var heroSig = (ft.presetId || '') + ':' + ft.heroBannerHtml.length + ':' + (ft.show3DArticles ? 1 : 0);
        if (!existingHero) {
          existingHero = document.createElement('div');
          existingHero.id = 'orderpulse-festival-hero';
          var mainEl = document.querySelector('main#MainContent, main, .content-for-layout');
          if (mainEl) {
            mainEl.insertBefore(existingHero, mainEl.firstChild);
          } else {
            document.body.insertBefore(existingHero, document.body.firstChild);
          }
        }
        if (existingHero.getAttribute('data-op-sig') !== heroSig) {
          existingHero.setAttribute('data-op-sig', heroSig);
          existingHero.innerHTML = ft.heroBannerHtml;
        }
      } else if (existingHero && existingHero.parentNode) {
        existingHero.parentNode.removeChild(existingHero);
      }

      var existingFx = document.getElementById('orderpulse-festival-fx');
      if (ft.enableFestiveEffects && ft.particlesHtml && document.body) {
        var fxSig = (ft.presetId || '') + ':' + ft.particlesHtml.length;
        if (!existingFx) {
          existingFx = document.createElement('div');
          existingFx.id = 'orderpulse-festival-fx';
          existingFx.setAttribute('aria-hidden', 'true');
          document.body.appendChild(existingFx);
        }
        if (existingFx.getAttribute('data-op-sig') !== fxSig) {
          existingFx.setAttribute('data-op-sig', fxSig);
          existingFx.innerHTML = ft.particlesHtml;
        }
      } else if (existingFx && existingFx.parentNode) {
        existingFx.parentNode.removeChild(existingFx);
      }

      try { mountFestivalRoamer(ft); } catch (e) {}
      try { mountWinterCardSnow(ft); } catch (e) {}
      try { mountFestivalStringLights(ft); } catch (e) {}
    } finally {
      isUpdatingOrderPulseDom = false;
    }
  }

  function fetchFestivalThemeNow(attempt) {
    var retryNum = typeof attempt === 'number' ? attempt : 0;
    var themeUrl = APP_ORIGIN + '/api/storefront/theme?_t=' + Date.now();
    fetch(themeUrl, { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (data && data.ok && Object.prototype.hasOwnProperty.call(data, 'festivalThemePayload')) {
          applyFestivalTheme(data.festivalThemePayload, false);
        }
      })
      .catch(function () {
        if (retryNum < 2) {
          setTimeout(function () {
            fetchFestivalThemeNow(retryNum + 1);
          }, retryNum === 0 ? 800 : 2000);
        }
      });
  }

  function fetchSeoSchemaOnly() {
    var url = APP_ORIGIN + '/api/storefront/pincode-check?pincode=&_t=' + Date.now();
    fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data.ok) return;
        if (Object.prototype.hasOwnProperty.call(data, 'festivalThemePayload')) {
          applyFestivalTheme(data.festivalThemePayload, false);
        }
        injectHeadSeoSchema(data);
      })
      .catch(function () {});
  }

  function bootstrapStorefront() {
    // Always remove any legacy pincode bar/cards/badges or stored customer pincode
    cleanupPincodeAttachments();

    // 1) If server pre-embedded an authoritative festival theme directly in widget.js, apply SYNCHRONOUSLY at 0ms
    if (
      PRELOADED_FESTIVAL_THEME &&
      typeof PRELOADED_FESTIVAL_THEME === 'object' &&
      (PRELOADED_FESTIVAL_THEME.enabled || PRELOADED_FESTIVAL_THEME.authoritative !== false)
    ) {
      applyFestivalTheme(PRELOADED_FESTIVAL_THEME, false);
    } else {
      var cachedTheme = loadFestivalCache();
      if (cachedTheme) {
        applyFestivalTheme(cachedTheme, true);
      }
      fetchFestivalThemeNow(0);
    }

    // 2) Inject invisible JSON-LD SEO schema into <head> only (zero storefront pincode UI/attachments)
    fetchSeoSchemaOnly();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapStorefront);
  } else {
    bootstrapStorefront();
  }
})();`;
}

export function registerStorefrontRoutes(app: Express) {
  app.options('/api/storefront/*', (_req: Request, res: Response) => {
    setPublicCors(res);
    res.sendStatus(204);
  });

  // Public Auto-Fetch Pincode via Vercel Edge Geo headers + Visitor IP + India Post fallback
  app.get('/api/storefront/auto-pincode', async (req: Request, res: Response) => {
    setPublicCors(res);

    const vercelCountry = String(req.headers['x-vercel-ip-country'] || '').trim().toUpperCase();
    const vercelPostal = normalizeIndianPincode(
      String(req.headers['x-vercel-ip-postal-code'] || '')
    );
    const vercelCityRaw = String(req.headers['x-vercel-ip-city'] || '').trim();
    const vercelCity = vercelCityRaw ? decodeURIComponent(vercelCityRaw) : '';
    const vercelRegion = String(req.headers['x-vercel-ip-country-region'] || '').trim();

    if (vercelCountry === 'IN' && vercelPostal) {
      res.json({
        ok: true,
        detected: true,
        pincode: vercelPostal,
        city: vercelCity,
        state: vercelRegion,
        source: 'vercel_edge',
      } satisfies PincodeAutoDetectResult);
      return;
    }

    if (vercelCountry === 'IN' && vercelCity) {
      const cityLookup = await lookupIndiaPostByCity(vercelCity);
      if (cityLookup) {
        res.json({
          ok: true,
          detected: true,
          pincode: cityLookup.pincode,
          city: cityLookup.city || vercelCity,
          state: cityLookup.state || vercelRegion,
          source: 'vercel_edge',
        } satisfies PincodeAutoDetectResult);
        return;
      }
    }

    const overrideIp = String(req.query.ip || '').trim();
    const clientIp = overrideIp || extractClientIpFromHeaders(req.headers);
    const detected = await detectPincodeFromIp(clientIp);
    res.json(detected);
  });

  // Public GPS Reverse-Geocode Pincode Lookup (Nominatim + India Post fallback)
  app.get('/api/storefront/reverse-pincode', async (req: Request, res: Response) => {
    setPublicCors(res);
    const lat = Number.parseFloat(String(req.query.lat || ''));
    const lon = Number.parseFloat(String(req.query.lon || ''));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      res.status(400).json({
        ok: false,
        detected: false,
        pincode: '',
        city: '',
        state: '',
        source: 'none',
        reason: 'Invalid latitude or longitude coordinates.',
      } satisfies PincodeAutoDetectResult);
      return;
    }

    try {
      const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&addressdetails=1&zoom=18`;
      const nomRes = await fetch(nomUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'OrderPulse-Storefront/1.0',
        },
        signal: AbortSignal.timeout(4000),
      });
      if (nomRes.ok) {
        const nomJson = (await nomRes.json()) as unknown;
        const parsed = extractPincodeFromReverseGeocode(nomJson);
        if (parsed.pincode) {
          res.json({
            ok: true,
            detected: true,
            pincode: parsed.pincode,
            city: parsed.city,
            state: parsed.state,
            source: 'gps_nominatim',
          } satisfies PincodeAutoDetectResult);
          return;
        }
        if (parsed.city) {
          const cityPin = await lookupIndiaPostByCity(parsed.city);
          if (cityPin) {
            res.json({
              ok: true,
              detected: true,
              pincode: cityPin.pincode,
              city: cityPin.city || parsed.city,
              state: cityPin.state || parsed.state,
              source: 'india_post',
            } satisfies PincodeAutoDetectResult);
            return;
          }
        }
      }
    } catch {
      // Fall back cleanly below
    }

    res.json({
      ok: true,
      detected: false,
      pincode: '',
      city: '',
      state: '',
      source: 'none',
      reason: 'Could not resolve an Indian pincode from GPS coordinates.',
    } satisfies PincodeAutoDetectResult);
  });

  // Ultra-fast direct CSS stylesheet endpoint for <head> link tag (served from Edge CDN in ~40ms)
  app.get('/api/storefront/theme.css', async (_req: Request, res: Response) => {
    setPublicCors(res);
    await store.refreshStorefrontConfigFast();
    const authoritative = store.isStorefrontConfigAuthoritative();
    const storefrontConfig = store.getStorefrontConfig();
    const festivalTheme = normalizeFestivalThemeConfig(storefrontConfig.festivalTheme);
    const css = festivalTheme.enabled
      ? buildFestivalThemePayload(festivalTheme, {
          catalogProducts: [],
          shopName: store.getSettings().shopName,
        }).css || buildFestivalStorefrontCss(festivalTheme)
      : '';
    res.setHeader('Content-Type', 'text/css; charset=utf-8');
    res.setHeader(
      'Cache-Control',
      authoritative
        ? 'public, max-age=15, s-maxage=30, stale-while-revalidate=120'
        : 'no-store, max-age=0'
    );
    res.send(css);
  });

  // Ultra-fast dedicated Festival Theme endpoint (~100ms fast RTDB config read, never blocked by orders/Delhivery)
  app.get('/api/storefront/theme', async (_req: Request, res: Response) => {
    setPublicCors(res);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    await store.refreshStorefrontConfigFast();
    const authoritative = store.isStorefrontConfigAuthoritative();
    const settings = store.getSettings();
    const storefrontConfig = store.getStorefrontConfig();
    const products = store.getProducts();
    const festivalTheme = normalizeFestivalThemeConfig(storefrontConfig.festivalTheme);
    const liveCatalog = festivalTheme.enabled
      ? await fetchLiveStorefrontCatalogForBanner(settings.shopifyStoreDomain, products)
      : [];
    const festivalThemePayload = {
      ...buildFestivalThemePayload(festivalTheme, {
        catalogProducts: liveCatalog,
        shopName: settings.shopName,
      }),
      authoritative,
    };
    res.json({
      ok: true,
      authoritative,
      updatedAt: festivalTheme.updatedAt || null,
      festivalThemePayload,
    });
  });

  // Public Storefront Pincode Check & Product Filter API (CORS-enabled for Shopify theme)
  app.get('/api/storefront/pincode-check', async (req: Request, res: Response) => {
    setPublicCors(res);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    await Promise.all([store.refreshStorefrontConfigFast(), store.ensureHydrated()]);
    const authoritative = store.isStorefrontConfigAuthoritative();
    const rawPin = String(req.query.pincode || '');
    const pincode = normalizeIndianPincode(rawPin);
    const settings = store.getSettings();
    const storefrontConfig = store.getStorefrontConfig();
    const products = store.getProducts();

    let delhivery = pincode
      ? await checkDelhiveryPincodeServiceability(settings.delhiveryApiToken, pincode)
      : null;

    // Enrich missing city/state from India Post when Delhivery token isn't configured or city is empty
    if (pincode && delhivery && !delhivery.city) {
      const indiaPost = await lookupIndiaPostByPincode(pincode);
      if (indiaPost) {
        delhivery = {
          ...delhivery,
          city: indiaPost.city || delhivery.city,
          state: indiaPost.state || delhivery.state,
        };
      }
    }

    const evaluated = products.map((product) => {
      const check = pincode
        ? evaluateProductForPincode(product, pincode, storefrontConfig, delhivery)
        : {
            productId: product.id,
            shopifyProductId: product.shopifyProductId,
            handle: product.handle,
            title: product.title,
            available: true,
            codAvailable: product.allowCod,
            estimatedDays: product.estimatedDeliveryDays ?? storefrontConfig.defaultDeliveryDays,
            reason: 'Enter pincode to verify exact delivery ETA.',
          };
      return {
        ...check,
        jsonLd: storefrontConfig.enableJsonLdSchema
          ? buildProductJsonLd(product, settings.shopifyStoreDomain, settings.shopName)
          : undefined,
      };
    });

    const geoConfig = store.getGeoSeoConfig();
    const bakeryGeoSchema =
      geoConfig.enabled && geoConfig.injectStorefrontGeoSchema !== false
        ? buildBakeryStorefrontSchema(geoConfig)
        : undefined;

    const festivalTheme = normalizeFestivalThemeConfig(storefrontConfig.festivalTheme);
    const liveCatalog = festivalTheme.enabled
      ? await fetchLiveStorefrontCatalogForBanner(settings.shopifyStoreDomain, products)
      : [];
    const festivalThemePayload = {
      ...buildFestivalThemePayload(festivalTheme, {
        catalogProducts: liveCatalog,
        shopName: settings.shopName,
      }),
      authoritative,
    };

    res.json({
      ok: true,
      pincode,
      delhivery,
      storefrontConfig,
      bakeryGeoSchema,
      festivalThemePayload,
      products: evaluated,
    });
  });

  // Live catalog products for Theme Studio auto-product 3D banner picker
  app.get('/api/storefront/festival-products', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const liveCatalog = await fetchLiveStorefrontCatalogForBanner(
      settings.shopifyStoreDomain,
      store.getProducts()
    );
    res.json({ ok: true, products: liveCatalog });
  });

  // Live Real Shopify Website Preview Proxy (renders actual merchant storefront with live festival theme preview)
  app.get('/api/storefront/preview', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const storefrontConfig = store.getStorefrontConfig();
    const savedTheme = normalizeFestivalThemeConfig(storefrontConfig.festivalTheme);

    const storeOrigin = normalizeShopPreviewOrigin(settings.shopifyStoreDomain);
    const pagePath = sanitizePreviewPath(String(req.query.path || '/'));
    const forceRefresh = String(req.query.refresh || '') === '1';

    const modeParam = String(req.query.mode || '').toLowerCase();
    const mode: 'festive' | 'original' =
      modeParam === 'original'
        ? 'original'
        : modeParam === 'festive'
          ? 'festive'
          : savedTheme.enabled
            ? 'festive'
            : 'original';

    const festivalParam = String(req.query.festival || '').trim();
    const intensityParam = String(req.query.intensity || '').trim();
    const bannerParam = req.query.banner;
    const fxParam = req.query.fx;
    const heroParam = req.query.hero;
    const art3dParam = req.query.art3d;
    const bg3dParam = req.query.bg3d;
    const snowCardsParam = req.query.snowcards;
    const picksParam =
      typeof req.query.picks === 'string' && req.query.picks.trim()
        ? req.query.picks
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
    const bannerTextParam =
      typeof req.query.bannerText === 'string' ? req.query.bannerText.trim().slice(0, 180) : undefined;

    const previewConfig = normalizeFestivalThemeConfig({
      ...savedTheme,
      enabled: mode === 'festive',
      selectedFestivalId: isValidFestivalThemeId(festivalParam)
        ? festivalParam
        : savedTheme.selectedFestivalId,
      intensity:
        intensityParam === 'subtle' || intensityParam === 'full'
          ? intensityParam
          : savedTheme.intensity,
      showAnnouncementBar:
        bannerParam === '0' ? false : bannerParam === '1' ? true : savedTheme.showAnnouncementBar,
      enableFestiveEffects:
        fxParam === '0' ? false : fxParam === '1' ? true : savedTheme.enableFestiveEffects,
      showHeroBanner:
        heroParam === '0' ? false : heroParam === '1' ? true : savedTheme.showHeroBanner,
      show3DArticles:
        art3dParam === '0' ? false : art3dParam === '1' ? true : savedTheme.show3DArticles,
      show3DBackground:
        bg3dParam === '0' ? false : bg3dParam === '1' ? true : savedTheme.show3DBackground,
      show3DCardSnow:
        snowCardsParam === '0' ? false : snowCardsParam === '1' ? true : savedTheme.show3DCardSnow,
      featuredProductHandles:
        picksParam !== undefined ? picksParam : savedTheme.featuredProductHandles,
      customBannerText: bannerTextParam !== undefined ? bannerTextParam : savedTheme.customBannerText,
    });

    const liveCatalog = await fetchLiveStorefrontCatalogForBanner(
      storeOrigin,
      store.getProducts()
    );
    const payload = buildFestivalThemePayload(previewConfig, {
      catalogProducts: liveCatalog,
      shopName: settings.shopName,
    });
    const targetUrl = `${storeOrigin}${pagePath}`;
    const cacheKey = targetUrl;
    const now = Date.now();
    let cached = !forceRefresh ? storefrontHtmlPreviewCache.get(cacheKey) : undefined;

    if (!cached || cached.expiresAtMs <= now) {
      try {
        const upstream = await fetch(targetUrl, {
          redirect: 'follow',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-IN,en;q=0.9',
          },
          signal: AbortSignal.timeout(12_000),
        });
        if (!upstream.ok) {
          throw new Error(`Shopify storefront responded with HTTP ${upstream.status}`);
        }
        const rawHtml = await upstream.text();
        let finalOrigin = storeOrigin;
        try {
          if (upstream.url) {
            finalOrigin = new URL(upstream.url).origin;
          }
        } catch {
          // Keep normalized store origin
        }
        cached = {
          html: rawHtml,
          finalOrigin,
          expiresAtMs: now + 90_000,
        };
        storefrontHtmlPreviewCache.set(cacheKey, cached);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load live Shopify website';
        res.status(502).setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Storefront Preview Error</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;padding:24px;text-align:center;"><div><h2 style="margin:0 0 8px;font-size:18px;">Unable to load live store preview</h2><p style="margin:0 0 14px;font-size:13px;color:#94a3b8;">${msg.replace(/</g, '&lt;')}</p><p style="margin:0;font-size:12px;color:#64748b;">Target store: ${storeOrigin.replace(/</g, '&lt;')}</p></div></body></html>`);
        return;
      }
    }

    const rewritten = rewriteShopifyHtmlForFestivalPreview(cached.html, cached.finalOrigin, {
      mode,
      payload,
      currentPath: pagePath,
    });

    res.removeHeader('X-Frame-Options');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(rewritten);
  });

  // Public Storefront Bridge Script served directly to the customer's Shopify storefront
  // Pre-embeds the live Festival Theme payload inside widget.js so applying takes 0ms on arrival (zero 2nd round-trip!)
  app.get('/api/storefront/widget.js', async (req: Request, res: Response) => {
    setPublicCors(res);
    await store.refreshStorefrontConfigFast();
    const authoritative = store.isStorefrontConfigAuthoritative();
    const settings = store.getSettings();
    const config = store.getStorefrontConfig();
    const origin = normalizeStorefrontOrigin(
      config.storefrontAppUrl,
      req.get('host'),
      req.headers['x-forwarded-proto'],
      req.protocol
    );
    const festivalTheme = normalizeFestivalThemeConfig(config.festivalTheme);
    const liveCatalog = festivalTheme.enabled
      ? await fetchLiveStorefrontCatalogForBanner(settings.shopifyStoreDomain, store.getProducts())
      : [];
    const preloadedTheme = {
      ...buildFestivalThemePayload(festivalTheme, {
        catalogProducts: liveCatalog,
        shopName: settings.shopName,
      }),
      authoritative,
    };
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader(
      'Cache-Control',
      authoritative
        ? 'public, max-age=10, s-maxage=20, stale-while-revalidate=60'
        : 'no-store, max-age=0'
    );
    res.send(buildStorefrontWidgetScript(origin, preloadedTheme));
  });

  // Sync live catalog from Shopify Admin GraphQL API (preserving existing local pincode rules)
  app.post('/api/products/sync-shopify', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const fetched = await fetchShopifyProducts(settings);
    if (!fetched.ok) {
      res.status(400).json({ ok: false, error: fetched.error });
      return;
    }

    const existingMap = new Map<string, ProductCatalogItem>();
    for (const item of store.getProducts()) {
      existingMap.set(item.shopifyProductId, item);
    }

    const now = new Date().toISOString();
    let newCount = 0;

    const merged: ProductCatalogItem[] = fetched.products.map((sp) => {
      const prev = existingMap.get(sp.shopifyProductId);
      if (!prev) newCount += 1;
      return {
        id: prev?.id || `prod-${sp.shopifyProductId}`,
        shopifyProductId: sp.shopifyProductId,
        title: sp.title,
        handle: sp.handle,
        status: sp.status,
        productType: sp.productType,
        vendor: sp.vendor,
        imageUrl: sp.imageUrl,
        imageAlt: sp.imageAlt || prev?.imageAlt || '',
        price: sp.price,
        currency: sp.currency,
        seoTitle: sp.seoTitle || prev?.seoTitle || '',
        seoDescription: sp.seoDescription || prev?.seoDescription || '',
        tags: sp.tags,
        pincodeMode: prev?.pincodeMode || 'all_india',
        allowedPincodes: prev?.allowedPincodes || [],
        blockedPincodes: prev?.blockedPincodes || [],
        allowCod: prev?.allowCod ?? true,
        estimatedDeliveryDays: prev?.estimatedDeliveryDays ?? null,
        updatedAt: now,
        shopifySyncedAt: now,
      };
    });

    // Preserve any local-only custom items that are not in Shopify yet
    const fetchedIds = new Set(fetched.products.map((p) => p.shopifyProductId));
    for (const prev of store.getProducts()) {
      if (!fetchedIds.has(prev.shopifyProductId) && !/^\d+$/.test(prev.shopifyProductId)) {
        merged.push(prev);
      }
    }

    store.setProducts(merged);
    await store.flushRemote();
    res.json({
      ok: true,
      importedCount: newCount,
      totalCount: merged.length,
      products: store.getProducts(),
    });
  });

  // Load deterministic sample products so users can test Pincode & SEO workflows immediately
  app.post('/api/products/load-samples', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const samples = createSampleCatalogProducts(settings.shopName);
    const existing = store.getProducts();
    const existingIds = new Set(existing.map((p) => p.shopifyProductId));
    const combined = [
      ...existing,
      ...samples.filter((s) => !existingIds.has(s.shopifyProductId)),
    ];
    store.setProducts(combined);
    await store.flushRemote();
    res.json({ ok: true, products: store.getProducts() });
  });

  // Add a product manually to Pincode & SEO catalog
  app.post('/api/products', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as Partial<ProductCatalogItem> & {
      allowedPincodesText?: string;
      blockedPincodesText?: string;
    };
    const title = String(body.title || '').trim();
    if (!title) {
      res.status(400).json({ ok: false, error: 'Product title is required.' });
      return;
    }

    const now = new Date().toISOString();
    const idSlug = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const mode: PincodeRuleMode =
      body.pincodeMode === 'allow_list' || body.pincodeMode === 'block_list'
        ? body.pincodeMode
        : 'all_india';

    const allowedPincodes = Array.isArray(body.allowedPincodes)
      ? parsePincodeListInput(body.allowedPincodes.join(','))
      : parsePincodeListInput(body.allowedPincodesText || '');
    const blockedPincodes = Array.isArray(body.blockedPincodes)
      ? parsePincodeListInput(body.blockedPincodes.join(','))
      : parsePincodeListInput(body.blockedPincodesText || '');

    const product: ProductCatalogItem = {
      id: `prod-local-${idSlug}`,
      shopifyProductId: `local-${idSlug}`,
      title,
      handle: slugifyProductHandle(body.handle || title) || `product-${idSlug}`,
      status: body.status === 'draft' || body.status === 'archived' ? body.status : 'active',
      productType: String(body.productType || 'General').trim(),
      vendor: String(body.vendor || store.getSettings().shopName || 'Store').trim(),
      imageUrl: String(body.imageUrl || '').trim(),
      imageAlt: String(body.imageAlt || '').trim(),
      price: String(body.price || '499.00').trim(),
      currency: String(body.currency || 'INR').trim() || 'INR',
      seoTitle: String(body.seoTitle || '').trim(),
      seoDescription: String(body.seoDescription || '').trim(),
      tags: String(body.tags || '').trim(),
      pincodeMode: mode,
      allowedPincodes,
      blockedPincodes,
      allowCod: body.allowCod !== false,
      estimatedDeliveryDays:
        typeof body.estimatedDeliveryDays === 'number' && Number.isFinite(body.estimatedDeliveryDays)
          ? Math.max(1, Math.min(30, Math.round(body.estimatedDeliveryDays)))
          : null,
      updatedAt: now,
      shopifySyncedAt: null,
    };

    store.upsertProduct(product);
    await store.flushRemote();
    res.json({ ok: true, product, products: store.getProducts() });
  });

  // Update Pincode availability rules for a product
  app.put('/api/products/:id/pincode', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const product = store.getProductById(String(req.params.id));
    if (!product) {
      res.status(404).json({ ok: false, error: 'Product not found' });
      return;
    }

    const body = (req.body || {}) as {
      pincodeMode?: PincodeRuleMode;
      allowedPincodes?: string[] | string;
      blockedPincodes?: string[] | string;
      allowCod?: boolean;
      estimatedDeliveryDays?: number | null;
    };

    const nextMode: PincodeRuleMode =
      body.pincodeMode === 'allow_list' ||
      body.pincodeMode === 'block_list' ||
      body.pincodeMode === 'all_india'
        ? body.pincodeMode
        : product.pincodeMode;

    const nextAllowed =
      body.allowedPincodes !== undefined
        ? parsePincodeListInput(
            Array.isArray(body.allowedPincodes)
              ? body.allowedPincodes.join(',')
              : body.allowedPincodes
          )
        : product.allowedPincodes;

    const nextBlocked =
      body.blockedPincodes !== undefined
        ? parsePincodeListInput(
            Array.isArray(body.blockedPincodes)
              ? body.blockedPincodes.join(',')
              : body.blockedPincodes
          )
        : product.blockedPincodes;

    const updated: ProductCatalogItem = {
      ...product,
      pincodeMode: nextMode,
      allowedPincodes: nextAllowed,
      blockedPincodes: nextBlocked,
      allowCod: typeof body.allowCod === 'boolean' ? body.allowCod : product.allowCod,
      estimatedDeliveryDays:
        body.estimatedDeliveryDays === null
          ? null
          : typeof body.estimatedDeliveryDays === 'number' &&
              Number.isFinite(body.estimatedDeliveryDays)
            ? Math.max(1, Math.min(30, Math.round(body.estimatedDeliveryDays)))
            : product.estimatedDeliveryDays,
      updatedAt: new Date().toISOString(),
    };

    store.upsertProduct(updated);
    await store.flushRemote();
    res.json({ ok: true, product: updated, products: store.getProducts() });
  });

  // Update SEO metadata for a product and push live to Shopify Admin API
  app.put('/api/products/:id/seo', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const product = store.getProductById(String(req.params.id));
    if (!product) {
      res.status(404).json({ ok: false, error: 'Product not found' });
      return;
    }

    const body = (req.body || {}) as {
      seoTitle?: string;
      seoDescription?: string;
      handle?: string;
      imageAlt?: string;
    };

    const nextHandle =
      body.handle !== undefined
        ? slugifyProductHandle(body.handle) || product.handle
        : product.handle;

    const updated: ProductCatalogItem = {
      ...product,
      seoTitle: body.seoTitle !== undefined ? String(body.seoTitle).trim() : product.seoTitle,
      seoDescription:
        body.seoDescription !== undefined
          ? String(body.seoDescription).trim()
          : product.seoDescription,
      handle: nextHandle,
      imageAlt: body.imageAlt !== undefined ? String(body.imageAlt).trim() : product.imageAlt,
      updatedAt: new Date().toISOString(),
    };

    const settings = store.getSettings();
    const shopifyRes = await updateShopifyProductSeo(settings, {
      shopifyProductId: updated.shopifyProductId,
      handle: updated.handle,
      seoTitle: updated.seoTitle,
      seoDescription: updated.seoDescription,
      imageAlt: updated.imageAlt,
    });

    if (shopifyRes.synced) {
      updated.shopifySyncedAt = new Date().toISOString();
    }

    store.upsertProduct(updated);
    await store.flushRemote();
    res.json({
      ok: true,
      shopifySynced: shopifyRes.synced,
      shopifyError: shopifyRes.error,
      product: updated,
      products: store.getProducts(),
    });
  });

  // Apply bulk SEO templates to missing or selected products
  app.post('/api/products/bulk-seo', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as {
      onlyMissing?: boolean;
      productIds?: string[];
      titleTemplate?: string;
      descriptionTemplate?: string;
      pushToShopify?: boolean;
    };

    const settings = store.getSettings();
    const config = store.getStorefrontConfig();
    const titleTpl = body.titleTemplate || config.seoTitleTemplate;
    const descTpl = body.descriptionTemplate || config.seoDescriptionTemplate;
    const targetIds = Array.isArray(body.productIds) ? new Set(body.productIds) : null;
    const onlyMissing = body.onlyMissing !== false;

    const products = store.getProducts();
    let updatedCount = 0;
    let shopifySyncedCount = 0;
    const now = new Date().toISOString();

    for (const p of products) {
      if (targetIds && !targetIds.has(p.id)) continue;
      const audit = computeSeoAudit(p);
      const nextTitle =
        !onlyMissing || !p.seoTitle.trim()
          ? renderBulkSeoTemplate(titleTpl, p, settings.shopName, 60)
          : p.seoTitle;
      const nextDesc =
        !onlyMissing || !p.seoDescription.trim()
          ? renderBulkSeoTemplate(descTpl, p, settings.shopName, 160)
          : p.seoDescription;
      const nextAlt = !p.imageAlt.trim() ? p.title : p.imageAlt;

      if (
        nextTitle !== p.seoTitle ||
        nextDesc !== p.seoDescription ||
        nextAlt !== p.imageAlt ||
        audit.score < 100
      ) {
        const nextProduct: ProductCatalogItem = {
          ...p,
          seoTitle: nextTitle,
          seoDescription: nextDesc,
          imageAlt: nextAlt,
          updatedAt: now,
        };
        if (body.pushToShopify) {
          const pushRes = await updateShopifyProductSeo(settings, {
            shopifyProductId: nextProduct.shopifyProductId,
            handle: nextProduct.handle,
            seoTitle: nextProduct.seoTitle,
            seoDescription: nextProduct.seoDescription,
            imageAlt: nextProduct.imageAlt,
          });
          if (pushRes.synced) {
            nextProduct.shopifySyncedAt = now;
            shopifySyncedCount += 1;
          }
        }
        store.upsertProduct(nextProduct);
        updatedCount += 1;
      }
    }

    await store.flushRemote();
    res.json({
      ok: true,
      updatedCount,
      shopifySyncedCount,
      products: store.getProducts(),
    });
  });

  app.delete('/api/products/:id', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const removed = store.deleteProduct(String(req.params.id));
    if (!removed) {
      res.status(404).json({ ok: false, error: 'Product not found' });
      return;
    }
    await store.flushRemote();
    res.json({ ok: true, products: store.getProducts() });
  });

  // Update Storefront & SEO Studio Configuration
  app.post('/api/storefront/config', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as Partial<StorefrontConfig>;
    const cur = store.getStorefrontConfig();
    const updated = store.updateStorefrontConfig({
      pincodeGateEnabled:
        typeof body.pincodeGateEnabled === 'boolean'
          ? body.pincodeGateEnabled
          : cur.pincodeGateEnabled,
      autoDetectPincode:
        typeof body.autoDetectPincode === 'boolean'
          ? body.autoDetectPincode
          : cur.autoDetectPincode,
      hideUnavailableProducts:
        typeof body.hideUnavailableProducts === 'boolean'
          ? body.hideUnavailableProducts
          : cur.hideUnavailableProducts,
      showDeliveryEstimateOnPdp:
        typeof body.showDeliveryEstimateOnPdp === 'boolean'
          ? body.showDeliveryEstimateOnPdp
          : cur.showDeliveryEstimateOnPdp,
      defaultDeliveryDays:
        typeof body.defaultDeliveryDays === 'number' && Number.isFinite(body.defaultDeliveryDays)
          ? Math.max(1, Math.min(30, Math.round(body.defaultDeliveryDays)))
          : cur.defaultDeliveryDays,
      pincodePromptTitle:
        typeof body.pincodePromptTitle === 'string'
          ? body.pincodePromptTitle.trim() || cur.pincodePromptTitle
          : cur.pincodePromptTitle,
      unavailableBadgeText:
        typeof body.unavailableBadgeText === 'string'
          ? body.unavailableBadgeText.trim() || cur.unavailableBadgeText
          : cur.unavailableBadgeText,
      seoTitleTemplate:
        typeof body.seoTitleTemplate === 'string'
          ? body.seoTitleTemplate.trim() || cur.seoTitleTemplate
          : cur.seoTitleTemplate,
      seoDescriptionTemplate:
        typeof body.seoDescriptionTemplate === 'string'
          ? body.seoDescriptionTemplate.trim() || cur.seoDescriptionTemplate
          : cur.seoDescriptionTemplate,
      enableJsonLdSchema:
        typeof body.enableJsonLdSchema === 'boolean'
          ? body.enableJsonLdSchema
          : cur.enableJsonLdSchema,
      storefrontAppUrl:
        typeof body.storefrontAppUrl === 'string'
          ? body.storefrontAppUrl.trim()
            ? normalizeStorefrontOrigin(body.storefrontAppUrl)
            : ''
          : cur.storefrontAppUrl,
      festivalTheme:
        body.festivalTheme !== undefined
          ? normalizeFestivalThemeConfig({
              ...cur.festivalTheme,
              ...body.festivalTheme,
              updatedAt: new Date().toISOString(),
            })
          : normalizeFestivalThemeConfig(cur.festivalTheme),
    });
    await store.flushRemote();

    // When Festival Theme is saved/toggled, immediately pre-bake it into Shopify's live theme.liquid (0ms load!)
    let shopifyThemeSync = null;
    if (body.festivalTheme !== undefined) {
      const settings = store.getSettings();
      const savedFestival = normalizeFestivalThemeConfig(updated.festivalTheme);
      const liveCatalog = savedFestival.enabled
        ? await fetchLiveStorefrontCatalogForBanner(settings.shopifyStoreDomain, store.getProducts())
        : [];
      const payload = buildFestivalThemePayload(savedFestival, {
        catalogProducts: liveCatalog,
        shopName: settings.shopName,
      });
      shopifyThemeSync = await syncShopifyFestivalThemeAsset(settings, payload);
    }

    res.json({ ok: true, storefrontConfig: updated, shopifyThemeSync });
  });

  // 1-click direct push / pre-bake of the active Festival Theme into Shopify's live layout/theme.liquid (0ms instant load)
  app.post('/api/storefront/sync-shopify-theme', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const storefrontConfig = store.getStorefrontConfig();
    const savedFestival = normalizeFestivalThemeConfig(storefrontConfig.festivalTheme);
    const liveCatalog = savedFestival.enabled
      ? await fetchLiveStorefrontCatalogForBanner(settings.shopifyStoreDomain, store.getProducts())
      : [];
    const payload = buildFestivalThemePayload(savedFestival, {
      catalogProducts: liveCatalog,
      shopName: settings.shopName,
    });
    const shopifyThemeSync = await syncShopifyFestivalThemeAsset(settings, payload);
    res.status(shopifyThemeSync.ok ? 200 : 400).json({
      ok: shopifyThemeSync.ok,
      shopifyThemeSync,
      storefrontConfig,
    });
  });

  // Attempt 1-click Shopify ScriptTag installation for the Storefront widget
  app.post('/api/storefront/install-shopify', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as { storefrontAppUrl?: string };
    let config = store.getStorefrontConfig();

    const submittedUrl =
      typeof body.storefrontAppUrl === 'string' ? body.storefrontAppUrl.trim() : '';
    if (submittedUrl) {
      const normalizedSubmitted = normalizeStorefrontOrigin(submittedUrl);
      if (normalizedSubmitted !== config.storefrontAppUrl) {
        config = store.updateStorefrontConfig({ storefrontAppUrl: normalizedSubmitted });
        await store.flushRemote();
      }
    }

    const origin = normalizeStorefrontOrigin(
      config.storefrontAppUrl,
      req.get('host'),
      req.headers['x-forwarded-proto'],
      req.protocol
    );

    if (!/^https:\/\//i.test(origin)) {
      res.status(400).json({
        ok: false,
        error:
          'Shopify ScriptTag requires a live HTTPS URL (http://localhost cannot be installed). Enter your live HTTPS URL (e.g. https://faridabad.broomiesbakery.in) in "Public App URL" below and click Install again.',
        storefrontConfig: config,
      });
      return;
    }

    const widgetUrl = `${origin}/api/storefront/widget.js`;
    const result = await installShopifyScriptTag(store.getSettings(), widgetUrl);
    res.status(result.ok ? 200 : 400).json({ ...result, widgetUrl, storefrontConfig: config });
  });

  // Remove any installed OrderPulse Storefront widget ScriptTag from Shopify
  app.post('/api/storefront/uninstall-shopify', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const result = await uninstallShopifyScriptTag(store.getSettings());
    const config = store.getStorefrontConfig();
    res.status(result.ok ? 200 : 400).json({ ...result, storefrontConfig: config });
  });
}
