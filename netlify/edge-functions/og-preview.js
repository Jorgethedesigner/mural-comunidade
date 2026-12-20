// Netlify Edge Function: gera prévia dinâmica (Open Graph) para WhatsApp,
// Telegram, Instagram, Facebook, X/Twitter, Discord etc.
// Navegadores comuns recebem o index.html normalmente via context.next().

const SUPABASE_URL = "https://cvqjmfnrrxyzsvlmfbtg.supabase.co";
const SUPABASE_KEY = "sb_publishable_4uoQEZRs5-ScRDigPh_tVQ_8MfeRCoL";

const BOT_UA_RE = /(whatsapp|facebookexternalhit|facebot|meta-externalagent|meta-externalfetcher|twitterbot|telegrambot|discordbot|slackbot|linkedinbot|pinterest|skypeuripreview|viber|line|kakaotalk|signal|imessage|embedly|quora link preview|outbrain|vkshare|w3c_validator|googlebot|bingbot|applebot|duckduckbot)/i;
const LOC_META_SEP = " || loc_meta:";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function cleanNeighborhood(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const idx = s.indexOf(LOC_META_SEP);
  return (idx === -1 ? s : s.slice(0, idx)).trim();
}

function formatBRL(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function safeHttpUrl(raw) {
  const u = String(raw || "").trim();
  return /^https?:\/\//i.test(u) ? u : "";
}

function truncate(str, max = 165) {
  const clean = String(str || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + "…";
}

function isCartDiscountToken(val) {
  const s = String(val || "").trim().toLowerCase();
  return s === "cart_disc:0" || s === "cart_disc:1";
}

function formatPriceTag(item) {
  const sec = String(item.section || "desapego").toLowerCase();
  const base = Math.max(0, Number(item.price) || 0);
  const disc = Math.min(95, Math.max(0, Number(item.discount_percent) || 0));
  const finalP = Number((base * (1 - disc / 100)).toFixed(2));

  if (sec === "desapego" || sec === "produtos_novos" || sec === "alimentos") {
    if (finalP <= 0 && base <= 0) return "";
    return disc > 0 ? `${formatBRL(finalP)} (-${disc}% OFF)` : formatBRL(finalP);
  }
  if (sec === "servicos") {
    const lbl = isCartDiscountToken(item.price_label) ? "" : String(item.price_label || "").trim();
    if (lbl) return lbl;
    return base > 0 ? `A partir de ${formatBRL(base)}` : "Sob orçamento";
  }
  if (sec === "doacoes") {
    if (item.donation_type === "caixinha") {
      const goal = Number(item.goal_amount) || 0;
      return goal > 0 ? `Meta: ${formatBRL(goal)}` : "Campanha solidária";
    }
    return "Grátis / Doação";
  }
  return "";
}

async function sbGet(pathAndQuery, timeoutMs = 3500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        Accept: "application/json",
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function buildOgHtml({ siteName, title, description, image, url, type = "website" }) {
  const safeImg = safeHttpUrl(image);
  const cardType = safeImg ? "summary_large_image" : "summary";
  const imgTags = safeImg
    ? `
  <meta property="og:image" content="${escapeHtml(safeImg)}">
  <meta property="og:image:secure_url" content="${escapeHtml(safeImg)}">
  <meta property="og:image:alt" content="${escapeHtml(title)}">
  <meta name="twitter:image" content="${escapeHtml(safeImg)}">`
    : "";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta property="og:type" content="${escapeHtml(type)}">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:site_name" content="${escapeHtml(siteName)}">
  <meta property="og:url" content="${escapeHtml(url)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">${imgTags}
  <meta name="twitter:card" content="${cardType}">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
</head>
<body>
  <p><a href="${escapeHtml(url)}">${escapeHtml(title)}</a></p>
</body>
</html>`;
}

export default async function handler(request, context) {
  const ua = request.headers.get("user-agent") || "";
  if (!BOT_UA_RE.test(ua)) {
    return await context.next();
  }

  try {
    const reqUrl = new URL(request.url);
    const itemParam = reqUrl.searchParams.get("item");
    const sellerParam = reqUrl.searchParams.get("vendedor") || reqUrl.searchParams.get("perfil");

    const settingsRows = await sbGet("site_settings?id=eq.1&select=site_title,site_subtitle,logo_url&limit=1");
    const settings = Array.isArray(settingsRows) && settingsRows[0] ? settingsRows[0] : {};
    const siteName = String(settings.site_title || "Mural da Comunidade").trim();
    const defaultDesc = String(
      settings.site_subtitle || "Desapegos, produtos novos, serviços, alimentos e doações da comunidade"
    ).trim();
    const defaultLogo = safeHttpUrl(settings.logo_url || "");

    const cleanCanonical = `${reqUrl.origin}${reqUrl.pathname}${reqUrl.search}`;

    if (itemParam) {
      const code = slugify(itemParam);
      if (code) {
        const rows = await sbGet(
          `listings?codigo=eq.${encodeURIComponent(code)}&approval_status=eq.aprovado&select=codigo,title,description,section,category,price,price_label,discount_percent,donation_type,goal_amount,neighborhood,photos&limit=1`
        );
        const item = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (item) {
          const priceTag = formatPriceTag(item);
          const title = priceTag ? `${item.title} — ${priceTag}` : item.title;
          const bairro = cleanNeighborhood(item.neighborhood);
          const metaParts = [item.category, bairro ? `📍 ${bairro}` : ""].filter(Boolean);
          const descBody = truncate(item.description || defaultDesc, 145);
          const description = metaParts.length ? `${metaParts.join(" • ")} — ${descBody}` : descBody;
          const photos = Array.isArray(item.photos) ? item.photos : [];
          const firstPhoto = safeHttpUrl(photos[0] || "");
          return new Response(
            buildOgHtml({
              siteName,
              title,
              description,
              image: firstPhoto || defaultLogo,
              url: cleanCanonical,
              type: "article",
            }),
            {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "public, max-age=300",
                "vary": "User-Agent",
              },
            }
          );
        }
      }
    }

    if (sellerParam) {
      const slug = slugify(sellerParam);
      if (slug) {
        const rows = await sbGet(
          `profiles?slug=eq.${encodeURIComponent(slug)}&select=slug,name,bio,headline,neighborhood,avatar_url,cover_url,account_type&limit=1`
        );
        const prof = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (prof) {
          const isPro = /^(professional|profissional|business|empresa|both|ambos)$/i.test(String(prof.account_type || ""));
          const title = `${prof.name} | ${siteName}`;
          const bairro = cleanNeighborhood(prof.neighborhood);
          const parts = [isPro && prof.headline ? prof.headline : "", bairro ? `📍 ${bairro}` : "", prof.bio || ""].filter(Boolean);
          const description = truncate(parts.join(" • ") || `Confira o perfil de ${prof.name} no ${siteName}.`, 160);
          const img = safeHttpUrl(prof.avatar_url || "") || (isPro ? safeHttpUrl(prof.cover_url || "") : "") || defaultLogo;
          return new Response(
            buildOgHtml({
              siteName,
              title,
              description,
              image: img,
              url: cleanCanonical,
              type: "profile",
            }),
            {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "public, max-age=300",
                "vary": "User-Agent",
              },
            }
          );
        }
      }
    }

    // Página inicial (ou item não encontrado): usa nome, descrição e logo do site_settings
    return new Response(
      buildOgHtml({
        siteName,
        title: siteName,
        description: truncate(defaultDesc, 160),
        image: defaultLogo,
        url: `${reqUrl.origin}${reqUrl.pathname}`,
        type: "website",
      }),
      {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=300",
          "vary": "User-Agent",
        },
      }
    );
  } catch (err) {
    return await context.next();
  }
}
