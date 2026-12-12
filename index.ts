// Edge Function "duel-pronote" — Duel de révisions
// Chaque joueur connecté (Google) importe SES notes Pronote du trimestre 2.
// La liaison Pronote (QR code + PIN) se fait avec la fonction "pronote-sync" (action "link"),
// qui enregistre la connexion dans public.pronote_auth pour l'utilisateur qui appelle.
//
// Appels (POST, JSON, avec la session de l'utilisateur dans Authorization) :
//   { "action": "status" }                         -> Pronote relié ou non
//   { "action": "import", "periode": "Trimestre 2" } -> ajoute les nouvelles notes au duel

import { createClient } from "npm:@supabase/supabase-js@2";
import {
  createSessionHandle,
  gradesOverview,
  loginToken,
  TabLocation,
} from "npm:@blockshub/pawnote-lts@1.6.4";

const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
// Une clé "sb_secret_" n'est pas un JWT : elle ne doit pas partir dans Authorization.
const fetchServeur: typeof fetch = (input, init) => {
  const h = new Headers(init?.headers);
  if ((h.get("Authorization") ?? "").startsWith("Bearer sb_")) h.delete("Authorization");
  return fetch(input, { ...init, headers: h });
};
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const db = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE_KEY, { ...opts, global: { fetch: fetchServeur } });
const authClient = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE_KEY, opts);

const PERIODE_PAR_DEFAUT = "Trimestre 2";
const LOCK_TTL_S = 90;
const LOCK_ATTENTE_MS = 40_000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

class Lisible extends Error {
  constructor(msg: string, public code = "erreur", public status = 400) { super(msg); }
}

const texte = (v: unknown) =>
  String(v ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim();

// Une note Pronote est un nombre, ou un état (absent, dispensé…) qu'on ignore.
const points = (v: any): number | null => {
  if (!v) return null;
  if (v.kind !== 0 && v.kind !== undefined) return null;
  const n = typeof v.points === "number" ? v.points : parseFloat(String(v.points).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

const joli = (m: string) =>
  String(m || "Matière").trim().toLowerCase().split(/\s+/)
    .map((w) => (/\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ").replace(/ (Et|De|Des|Du|La|Le|Les) /g, (x) => x.toLowerCase()).slice(0, 30);

async function empreinte(s: string) {
  const o = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(o.slice(0, 12), (x) => x.toString(16).padStart(2, "0")).join("");
}

// Le jeton Pronote change à chaque connexion : un verrou par compte évite deux connexions en même temps.
async function avecVerrou<T>(userId: string, travail: () => Promise<T>): Promise<T> {
  const holder = crypto.randomUUID();
  const limite = Date.now() + LOCK_ATTENTE_MS;
  for (;;) {
    const { data, error } = await db.rpc("pronote_mcp_acquire", { p_user_id: userId, p_holder: holder, p_ttl_seconds: LOCK_TTL_S });
    if (error) throw error;
    if (data === true) break;
    if (Date.now() > limite) throw new Lisible("Pronote est occupé, réessaie dans une minute.", "occupe", 409);
    await new Promise((r) => setTimeout(r, 750));
  }
  try { return await travail(); }
  finally { await db.rpc("pronote_mcp_release", { p_user_id: userId, p_holder: holder }); }
}

async function connexion(userId: string) {
  const lire = async () => {
    const { data, error } = await db.from("pronote_auth").select("*").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    return data;
  };
  const essayer = async (a: any) => {
    const session = createSessionHandle();
    const r: any = await loginToken(session, {
      url: a.url, kind: a.kind, username: a.username, token: a.token, deviceUUID: a.device_uuid,
      ...(a.navigator_identifier ? { navigatorIdentifier: a.navigator_identifier } : {}),
    } as any);
    const { error } = await db.from("pronote_auth").update({
      url: r.url, username: r.username, token: r.token, kind: r.kind,
      navigator_identifier: r.navigatorIdentifier ?? null, status: "ok", last_error: null,
      updated_at: new Date().toISOString(),
    }).eq("user_id", userId);
    if (error) throw error;
    return session;
  };
  const a = await lire();
  if (!a) throw new Lisible("Ton Pronote n'est pas encore relié.", "non_relie", 404);
  try { return await essayer(a); }
  catch (e) {
    // Une autre appli a pu renouveler le jeton juste avant : on réessaie avec le nouveau.
    const b = await lire();
    if (b && b.token !== a.token) return await essayer(b);
    await db.from("pronote_auth").update({
      status: "reconnect", last_error: String((e as Error)?.message ?? e).slice(0, 300),
      updated_at: new Date().toISOString(),
    }).eq("user_id", userId);
    throw new Lisible("Pronote refuse la connexion. Refais le QR code pour relier ton compte.", "reconnecter", 409);
  }
}

async function importer(userId: string, nomPeriode: string) {
  return await avecVerrou(userId, async () => {
    const s: any = await connexion(userId);
    const tab = s.userResource?.tabs?.get(TabLocation.Grades);
    if (!tab) throw new Lisible("Ton établissement n'ouvre pas les notes sur Pronote.", "pas_de_notes");
    const p = tab.periods.find((x: any) => String(x.name).toLowerCase() === nomPeriode.toLowerCase());
    if (!p) {
      throw new Lisible(
        `Pas de « ${nomPeriode} » sur ton Pronote. Périodes : ${tab.periods.map((x: any) => x.name).join(", ")}.`,
        "periode_inconnue",
      );
    }
    const o: any = await gradesOverview(s, p);
    const lignes: any[] = [];
    for (const n of o.grades ?? []) {
      if (n.isBonus || n.isOptional) continue;
      const g = points(n.value), mx = points(n.outOf) ?? 20;
      if (g === null || !(mx > 0) || g > mx) continue;
      const date = new Date(n.date).toISOString().slice(0, 10);
      const matiere = n.subject?.name ?? "";
      const titre = texte(n.comment).slice(0, 80);
      const coef = typeof n.coefficient === "number" && n.coefficient > 0 ? Math.min(20, n.coefficient) : 1;
      lignes.push({
        user_id: userId, kind: "note", subject: joli(matiere), grade: g, max: mx, coef, date,
        src: "pronote", title: titre || null,
        ext_id: "pronote:" + (await empreinte([p.name, matiere, date, titre, g, mx].join("|"))),
      });
    }
    let ajoutees: any[] = [];
    if (lignes.length) {
      const { data, error } = await db.from("duel_entries")
        .upsert(lignes, { onConflict: "user_id,ext_id", ignoreDuplicates: true }).select("id, grade, max, coef");
      if (error) throw error;
      ajoutees = data ?? [];
    }
    await db.from("duel_players").update({ pronote_at: new Date().toISOString() }).eq("user_id", userId);
    return { ok: true, periode: p.name, trouvees: lignes.length, ajoutees: ajoutees.length };
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST uniquement" }, 405);
  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data } = jwt ? await authClient.auth.getUser(jwt) : { data: { user: null } };
    const user = data.user;
    if (!user) return json({ error: "Connecte-toi d'abord.", code: "non_connecte" }, 401);

    const { data: joueur } = await db.from("duel_players").select("user_id").eq("user_id", user.id).maybeSingle();
    if (!joueur) return json({ error: "Rejoins d'abord le duel.", code: "pas_membre" }, 403);

    let body: any = {};
    try { body = await req.json(); } catch { /* vide */ }

    if (body.action === "status") {
      const { data: a } = await db.from("pronote_auth").select("status, updated_at").eq("user_id", user.id).maybeSingle();
      return json({ relie: !!a, etat: a?.status ?? null });
    }
    if (body.action === "import") {
      const per = typeof body.periode === "string" && body.periode.length <= 40 ? body.periode : PERIODE_PAR_DEFAUT;
      return json(await importer(user.id, per));
    }
    return json({ error: "action inconnue" }, 400);
  } catch (e) {
    if (e instanceof Lisible) return json({ error: e.message, code: e.code }, e.status);
    console.error("duel-pronote", (e as Error)?.name, String((e as Error)?.message).slice(0, 300));
    return json({ error: "Pronote n'a pas pu répondre. Réessaie plus tard.", code: "erreur" }, 500);
  }
});
