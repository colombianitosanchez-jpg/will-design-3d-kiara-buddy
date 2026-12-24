// =====================================================================
// WILL DESIGN 3D · Copia tus fotos, videos y GIF al Supabase nuevo.
//
// Las direcciones de las imágenes guardadas en tus productos, carrusel,
// contenido, servicios, etc. todavía apuntan al almacenamiento de Lovable.
// Este script descarga cada archivo, lo sube al mismo contenedor y ruta en
// tu Supabase nuevo y reemplaza la dirección guardada por la nueva.
// Se puede ejecutar varias veces sin duplicar nada.
//
// Uso (después de restaurar-datos.sh):
//   npm install            (solo la primera vez)
//   export NEW_SUPABASE_URL='https://TUREF.supabase.co'
//   export NEW_SUPABASE_SERVICE_ROLE_KEY='tu service_role / secret key'
//   node selfhost/migrar-imagenes.mjs
// =====================================================================
import { createClient } from "@supabase/supabase-js";
import { MEDIA_COLUMNS, readBoundedMedia, validateMediaSource } from "./media-migration-security.mjs";

const NEW_URL = (process.env.NEW_SUPABASE_URL ?? "").replace(/\/+$/, "");
const KEY = process.env.NEW_SUPABASE_SERVICE_ROLE_KEY ?? "";
const SOURCE_URL = (process.env.SOURCE_SUPABASE_URL ?? "").replace(/\/+$/, "");
if (!NEW_URL || !KEY || !SOURCE_URL || !validateMediaSource(`${SOURCE_URL}/storage/v1/object/public/product-images/check.png`, SOURCE_URL)) {
  console.error("Faltan los datos del destino o SOURCE_SUPABASE_URL (origen autorizado de las imágenes).");
  process.exit(1);
}
const NEW_HOST = new URL(NEW_URL).host;
const TEN_YEARS = 60 * 60 * 24 * 365 * 10;

// Tabla -> llave primaria
const TABLES = {
  admin_settings: "id", attribute_values: "id", attributes: "id", brands: "id",
  categories: "id", category_attributes: "id", hero_carousel: "id", knowledge_base: "id",
  menu_items: "id", message_templates: "id", messaging_settings: "id",
  notification_settings: "id", order_items: "id", orders: "id", payment_methods: "id",
  pricing_rules: "id", product_attribute_values: "id", products: "id", quoter_fields: "id",
  quoter_services: "id", quotes: "id", saved_quotes: "id", site_content: "key",
  site_services: "id", product_move_history: "id",
};

const sb = createClient(NEW_URL, KEY, { auth: { persistSession: false } });
const RE = /https:\/\/([a-z0-9-]+\.supabase\.co)\/storage\/v1\/object\/(?:sign|public)\/([^/?"\s\\]+)\/([^?"\s\\]+)(\?token=[^"\s\\&]+)?/g;

const done = new Map(); // url vieja -> url nueva
const failed = new Set();

async function migrate(oldUrl) {
  if (done.has(oldUrl)) return done.get(oldUrl);
  const target = validateMediaSource(oldUrl, SOURCE_URL);
  if (!target) return null;
  const { bucket, path } = target;
  try {
    // ¿Ya está en el Supabase nuevo? (ejecución repetida)
    const exists = await sb.storage.from(bucket).createSignedUrl(path, 60);
    if (exists.error) {
      const res = await fetch(oldUrl, { redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`descarga ${res.status}`);
      const blob = await readBoundedMedia(res);
      const up = await sb.storage.from(bucket).upload(path, blob, {
        upsert: false,
        contentType: blob.type,
      });
      if (up.error) throw new Error(up.error.message);
    }
    const signed = await sb.storage.from(bucket).createSignedUrl(path, TEN_YEARS);
    if (signed.error) throw new Error(signed.error.message);
    done.set(oldUrl, signed.data.signedUrl);
    console.log("  ✓", bucket + "/" + path);
    return signed.data.signedUrl;
  } catch (e) {
    failed.add(`${bucket}/${path} (${e.message})`);
    done.set(oldUrl, null);
    return null;
  }
}

async function replaceIn(text) {
  const matches = [...text.matchAll(RE)].filter((m) => m[1] !== NEW_HOST);
  let out = text;
  for (const m of matches) {
    const nu = await migrate(m[0]);
    if (nu) out = out.split(m[0]).join(nu);
  }
  return out;
}

// Crea los contenedores si faltan (privados, como en la web original)
for (const b of ["product-images", "site-media", "quote-files"]) {
  const { error } = await sb.storage.getBucket(b);
  if (error) await sb.storage.createBucket(b, { public: false });
}

let rowsChanged = 0;
for (const [table, pk] of Object.entries(TABLES)) {
  const allowedColumns = MEDIA_COLUMNS[table];
  if (!allowedColumns) continue;
  console.log(`Revisando ${table}…`);
  for (let from = 0; ; from += 500) {
    const { data, error } = await sb.from(table).select("*").order(pk).range(from, from + 499);
    if (error) { console.error(`  ! ${table}: ${error.message}`); break; }
    if (!data?.length) break;
    for (const row of data) {
      const patch = {};
      for (const [col, val] of Object.entries(row)) {
        if (val == null || col === pk || !allowedColumns.includes(col)) continue;
        const isText = typeof val === "string";
        const text = isText ? val : JSON.stringify(val);
        if (!text.includes("supabase.co/storage/v1/object/")) continue;
        const next = await replaceIn(text);
        if (next !== text) patch[col] = isText ? next : JSON.parse(next);
      }
      if (Object.keys(patch).length) {
        const { error: upErr } = await sb.from(table).update(patch).eq(pk, row[pk]);
        if (upErr) console.error(`  ! ${table} ${row[pk]}: ${upErr.message}`);
        else rowsChanged++;
      }
    }
    if (data.length < 500) break;
  }
}

console.log(`\nArchivos copiados: ${[...done.values()].filter(Boolean).length}`);
console.log(`Registros actualizados: ${rowsChanged}`);
if (failed.size) {
  console.log(`\nNo se pudieron copiar ${failed.size} archivos (súbelos a mano desde Lovable → Storage):`);
  for (const f of failed) console.log("  -", f);
}
